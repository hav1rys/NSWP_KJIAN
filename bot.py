import asyncio
import os
import re
import sqlite3
from urllib.parse import urlparse

import discord
from discord import app_commands
from dotenv import load_dotenv
from config_store import load_config

load_dotenv()
TOKEN = os.getenv("DISCORD_TOKEN", "")
config = load_config()
GUILD_ID = int(config["guild_id"] or 0)
LOBBY_ID = int(config["voice_lobby"] or 0)
APPLICATION_CHANNEL = int(config["application_channel"])
MEMBERS_CHANNEL = int(config["members_channel"])

db = sqlite3.connect("clan.sqlite3")
db.row_factory = sqlite3.Row
db.executescript("""
CREATE TABLE IF NOT EXISTS applications (
 id INTEGER PRIMARY KEY AUTOINCREMENT, guild INTEGER NOT NULL,
 user INTEGER NOT NULL, kind TEXT NOT NULL, name TEXT NOT NULL,
 nick TEXT, uid TEXT, hours TEXT NOT NULL, frequency TEXT NOT NULL,
 screenshot TEXT, status TEXT NOT NULL DEFAULT 'pending',
 message INTEGER
);
CREATE TABLE IF NOT EXISTS members (
 guild INTEGER NOT NULL, user INTEGER NOT NULL, application INTEGER NOT NULL,
 message INTEGER, PRIMARY KEY (guild, user)
);
CREATE TABLE IF NOT EXISTS voices (
 channel INTEGER PRIMARY KEY, guild INTEGER NOT NULL, owner INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS settings (
 guild INTEGER PRIMARY KEY, lobby INTEGER NOT NULL
);
""")
db.commit()
review_lock = asyncio.Lock()
voice_lock = asyncio.Lock()


def safe(value):
    return discord.utils.escape_markdown(discord.utils.escape_mentions(str(value)))


def lobby_id(guild_id):
    if LOBBY_ID:
        return LOBBY_ID
    row = db.execute("SELECT lobby FROM settings WHERE guild=?", (guild_id,)).fetchone()
    return row["lobby"] if row else LOBBY_ID


def application_embed(row):
    title = "Заявка в клан" if row["kind"] == "player" else "Заявка софтера"
    embed = discord.Embed(title=f"{title} №{row['id']}", color=discord.Color.blurple())
    embed.add_field(name="Discord", value=f"<@{row['user']}>", inline=False)
    embed.add_field(name="Имя", value=safe(row["name"]))
    if row["nick"]:
        embed.add_field(name="Игровой ник", value=safe(row["nick"]))
    if row["uid"]:
        embed.add_field(name="UID", value=safe(row["uid"]))
    embed.add_field(name="Количество часов", value=safe(row["hours"]))
    embed.add_field(name="Как часто играет", value=safe(row["frequency"]))
    if row["screenshot"]:
        embed.add_field(name="Скриншот", value=row["screenshot"], inline=False)
    labels = {"pending": "На рассмотрении", "approved": "Одобрена", "rejected": "Отклонена"}
    embed.set_footer(text=labels[row["status"]])
    return embed


def get_application(app_id):
    return db.execute("SELECT * FROM applications WHERE id=?", (app_id,)).fetchone()


class ApplicationModal(discord.ui.Modal):
    def __init__(self, kind):
        super().__init__(title="Заявка в клан" if kind == "player" else "Заявка софтера")
        self.kind = kind
        self.name_field = discord.ui.TextInput(label="Имя", max_length=80)
        self.add_item(self.name_field)
        if kind == "player":
            self.nick_field = discord.ui.TextInput(label="Игровой ник", max_length=80)
            self.uid_field = discord.ui.TextInput(
                label="UID", placeholder="Esc → справа вверху под ником", max_length=80
            )
            self.add_item(self.nick_field)
            self.add_item(self.uid_field)
        self.hours_field = discord.ui.TextInput(label="Количество часов", max_length=30)
        self.frequency_field = discord.ui.TextInput(label="Как часто играешь", max_length=200)
        self.add_item(self.hours_field)
        self.add_item(self.frequency_field)
        if kind == "software":
            self.link_field = discord.ui.TextInput(
                label="Скриншот доказательства наличия чита",
                placeholder="Ссылка на скриншот с Imgur или Япикс",
                max_length=500,
            )
            self.add_item(self.link_field)

    async def on_submit(self, interaction):
        if not interaction.guild:
            await interaction.response.send_message("Доступно только на сервере.", ephemeral=True)
            return
        link = str(self.link_field.value).strip() if self.kind == "software" else None
        if self.kind == "software":
            try:
                parsed = urlparse(link)
                valid_link = parsed.scheme in ("http", "https") and bool(parsed.hostname)
            except ValueError:
                valid_link = False
            if not valid_link:
                await interaction.response.send_message("Укажи корректную ссылку на скриншот.", ephemeral=True)
                return
        hours = str(self.hours_field.value).strip()
        if not re.fullmatch(r"\d+(?:[.,]\d+)?", hours):
            await interaction.response.send_message("Количество часов должно быть числом.", ephemeral=True)
            return
        await interaction.response.defer(ephemeral=True)
        channel = interaction.guild.get_channel(APPLICATION_CHANNEL)
        if not isinstance(channel, discord.TextChannel):
            await interaction.followup.send("Канал заявок недоступен.", ephemeral=True)
            return
        existing = db.execute(
            "SELECT id FROM applications WHERE guild=? AND user=? AND status='pending'",
            (interaction.guild_id, interaction.user.id),
        ).fetchone()
        if existing:
            await interaction.followup.send("У тебя уже есть заявка на рассмотрении.", ephemeral=True)
            return
        cursor = db.execute(
            "INSERT INTO applications (guild,user,kind,name,nick,uid,hours,frequency,screenshot) VALUES (?,?,?,?,?,?,?,?,?)",
            (interaction.guild_id, interaction.user.id, self.kind, str(self.name_field.value),
             str(self.nick_field.value) if self.kind == "player" else None,
             str(self.uid_field.value) if self.kind == "player" else None,
             hours, str(self.frequency_field.value), link),
        )
        app_id = cursor.lastrowid
        db.commit()
        try:
            message = await channel.send(embed=application_embed(get_application(app_id)), view=ReviewView(),
                                         allowed_mentions=discord.AllowedMentions.none())
        except discord.HTTPException:
            db.execute("DELETE FROM applications WHERE id=?", (app_id,))
            db.commit()
            await interaction.followup.send("Не удалось отправить заявку. Проверь права бота.", ephemeral=True)
            return
        db.execute("UPDATE applications SET message=? WHERE id=?", (message.id, app_id))
        db.commit()
        await interaction.followup.send(f"Заявка №{app_id} отправлена.", ephemeral=True)


class Panel(discord.ui.View):
    def __init__(self):
        super().__init__(timeout=None)

    @discord.ui.button(label="Заявка в клан", style=discord.ButtonStyle.primary, custom_id="clan:player")
    async def player(self, interaction, button):
        await interaction.response.send_modal(ApplicationModal("player"))

    @discord.ui.button(label="Заявка софтера", style=discord.ButtonStyle.secondary, custom_id="clan:software")
    async def software(self, interaction, button):
        await interaction.response.send_modal(ApplicationModal("software"))


async def review(interaction, status):
    if not interaction.guild or not interaction.user.guild_permissions.manage_guild:
        await interaction.response.send_message("Нужны права управления сервером.", ephemeral=True)
        return
    await interaction.response.defer(ephemeral=True)
    async with review_lock:
        row = db.execute("SELECT * FROM applications WHERE message=? AND guild=?",
                         (interaction.message.id, interaction.guild_id)).fetchone()
        if not row or row["status"] != "pending":
            await interaction.followup.send("Заявка уже рассмотрена или не найдена.", ephemeral=True)
            return
        if status == "approved":
            channel = interaction.guild.get_channel(MEMBERS_CHANNEL)
            if not isinstance(channel, discord.TextChannel):
                await interaction.followup.send("Канал участников недоступен.", ephemeral=True)
                return
            member_row = db.execute("SELECT message FROM members WHERE guild=? AND user=?",
                                    (interaction.guild_id, row["user"])).fetchone()
            content = (f"**{safe(row['name'])}** · <@{row['user']}>\n"
                       f"Тип: {'Игрок' if row['kind'] == 'player' else 'Софтёр'}")
            if row["nick"]:
                content += f" · Ник: {safe(row['nick'])}"
            try:
                msg = None
                if member_row and member_row["message"]:
                    try:
                        msg = await channel.fetch_message(member_row["message"])
                    except discord.NotFound:
                        pass
                if msg:
                    await msg.edit(content=content, allowed_mentions=discord.AllowedMentions.none())
                else:
                    msg = await channel.send(content, allowed_mentions=discord.AllowedMentions.none())
            except discord.HTTPException:
                await interaction.followup.send("Не удалось обновить список участников. Проверь права бота.", ephemeral=True)
                return
            db.execute("INSERT OR REPLACE INTO members (guild,user,application,message) VALUES (?,?,?,?)",
                       (interaction.guild_id, row["user"], row["id"], msg.id))
        db.execute("UPDATE applications SET status=? WHERE id=?", (status, row["id"]))
        db.commit()
        try:
            await interaction.message.edit(embed=application_embed(get_application(row["id"])), view=None)
        except discord.HTTPException:
            pass
        await interaction.followup.send("Решение сохранено.", ephemeral=True)


class ReviewView(discord.ui.View):
    def __init__(self):
        super().__init__(timeout=None)

    @discord.ui.button(label="Одобрить", style=discord.ButtonStyle.success, custom_id="clan:approve")
    async def approve(self, interaction, button):
        await review(interaction, "approved")

    @discord.ui.button(label="Отклонить", style=discord.ButtonStyle.danger, custom_id="clan:reject")
    async def reject(self, interaction, button):
        await review(interaction, "rejected")


class ClanBot(discord.Client):
    def __init__(self):
        intents = discord.Intents.default()
        intents.voice_states = True
        super().__init__(intents=intents)
        self.tree = app_commands.CommandTree(self)

    async def setup_hook(self):
        self.add_view(Panel())
        self.add_view(ReviewView())
        if GUILD_ID:
            guild = discord.Object(id=GUILD_ID)
            self.tree.copy_global_to(guild=guild)
            await self.tree.sync(guild=guild)
        else:
            await self.tree.sync()

    async def on_ready(self):
        print(f"Бот запущен: {self.user}")
        async with voice_lock:
            for row in db.execute("SELECT channel,guild FROM voices").fetchall():
                guild = self.get_guild(row["guild"])
                if not guild:
                    continue
                channel = guild.get_channel(row["channel"])
                if channel is None:
                    db.execute("DELETE FROM voices WHERE channel=?", (row["channel"],))
                elif isinstance(channel, discord.VoiceChannel) and not channel.members:
                    await self.remove_voice(channel)
            db.commit()

    async def remove_voice(self, channel):
        try:
            await channel.delete(reason="Пустой временный канал")
        except discord.NotFound:
            pass
        except discord.HTTPException as exc:
            print(f"Не удалось удалить голосовой канал {channel.id}: {exc}")
            return
        db.execute("DELETE FROM voices WHERE channel=?", (channel.id,))
        db.commit()

    async def on_voice_state_update(self, member, before, after):
        if member.bot or before.channel == after.channel:
            return
        async with voice_lock:
            if after.channel and after.channel.id == lobby_id(member.guild.id):
                # Check the live voice state in case the member has already left.
                if member.voice and member.voice.channel == after.channel:
                    try:
                        channel = await member.guild.create_voice_channel(
                            name=f"🔊 {member.display_name}"[:100], category=after.channel.category,
                            reason="Персональный голосовой канал",
                        )
                        db.execute("INSERT INTO voices VALUES (?,?,?)", (channel.id, member.guild.id, member.id))
                        db.commit()
                        try:
                            await member.move_to(channel, reason="Персональный канал")
                        except discord.HTTPException:
                            await self.remove_voice(channel)
                    except discord.HTTPException as exc:
                        print(f"Не удалось создать голосовой канал: {exc}")
            if before.channel:
                tracked = db.execute("SELECT channel FROM voices WHERE channel=?", (before.channel.id,)).fetchone()
                if tracked and not before.channel.members:
                    await self.remove_voice(before.channel)


bot = ClanBot()


@bot.tree.command(name="setup", description="Опубликовать формы и настроить голосовой канал")
@app_commands.default_permissions(manage_guild=True)
@app_commands.checks.has_permissions(manage_guild=True)
@app_commands.describe(lobby="Канал входа для создания войса. Если не выбран, создаётся новый.")
async def setup(interaction: discord.Interaction, lobby: discord.VoiceChannel | None = None):
    if not interaction.guild:
        await interaction.response.send_message("Команда доступна на сервере.", ephemeral=True)
        return
    await interaction.response.defer(ephemeral=True)
    if LOBBY_ID and lobby and lobby.id != LOBBY_ID:
        await interaction.followup.send("Канал войсов задан в настройках панели. Измени его там и перезапусти бота.", ephemeral=True)
        return
    channel = interaction.guild.get_channel(APPLICATION_CHANNEL)
    members = interaction.guild.get_channel(MEMBERS_CHANNEL)
    if not isinstance(channel, discord.TextChannel) or not isinstance(members, discord.TextChannel):
        await interaction.followup.send("Проверь ID каналов и доступ бота к ним.", ephemeral=True)
        return
    try:
        if lobby is None:
            previous = interaction.guild.get_channel(lobby_id(interaction.guild_id))
            lobby = previous if isinstance(previous, discord.VoiceChannel) else None
        if lobby is None:
            lobby = await interaction.guild.create_voice_channel("➕ Создать войс")
        db.execute("INSERT OR REPLACE INTO settings VALUES (?,?)", (interaction.guild_id, lobby.id))
        db.commit()
        await channel.send("**Заявки в клан**\nВыбери нужную форму. Софтёру нужно загрузить скриншот на Imgur или Япикс и вставить ссылку.", view=Panel())
        await interaction.followup.send(f"Панель опубликована. Канал входа для войсов: {lobby.mention}", ephemeral=True)
    except discord.HTTPException:
        await interaction.followup.send("Не удалось завершить настройку. Проверь права бота.", ephemeral=True)


@bot.tree.error
async def command_error(interaction, error):
    message = "Нет прав для команды." if isinstance(error, app_commands.CheckFailure) else "Ошибка команды. Проверь журнал бота."
    if interaction.response.is_done():
        await interaction.followup.send(message, ephemeral=True)
    else:
        await interaction.response.send_message(message, ephemeral=True)
    print(error)


if __name__ == "__main__":
    if not TOKEN:
        raise SystemExit("Укажи DISCORD_TOKEN в файле .env")
    bot.run(TOKEN)
