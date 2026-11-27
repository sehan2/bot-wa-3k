
import makeWASocket, {
    DisconnectReason,
    useMultiFileAuthState
} from 'baileys';

import fs from 'node:fs';
import pino from 'pino';
import qrcode from 'qrcode-terminal';

import config from './config.js';

import {
    isOwner
} from './security.js';

import {
    handleModeration,
    autoModeration
} from './moderation.js';

import {
    askAI,
    resetMemory,
    model
} from './ai.js';

process.umask(0o077);

// =============================
// DATABASE PENGATURAN BOT
// =============================

const SETTINGS_FILE = new URL(
    './settings.json',
    import.meta.url
);

let settings = {
    name: config.name,
    autoReply: config.autoReply,
    aiEnabled: config.aiEnabled,
    rules: {}
};

try {

    const saved = JSON.parse(
        fs.readFileSync(
            SETTINGS_FILE,
            'utf8'
        )
    );

    settings = {
        ...settings,
        ...saved
    };

} catch (error) {

    if (error.code !== 'ENOENT') {
        throw error;
    }
}

function saveSettings() {

    const temp = new URL(
        './settings.tmp',
        import.meta.url
    );

    fs.writeFileSync(
        temp,
        JSON.stringify(settings, null, 2),
        { mode: 0o600 }
    );

    fs.renameSync(temp, SETTINGS_FILE);
}

// =============================
// VARIABEL BOT
// =============================

const startedAt = Date.now();

const seenMessages = new Map();
const lastReply = new Map();
const privateAI = new Set();

// =============================
// BATAS PENYIMPANAN CACHE
// =============================

function cleanCache(cache, ttl, max) {

    const now = Date.now();

    for (const [key, time] of cache) {

        if (now - time > ttl) {
            cache.delete(key);
        }
    }

    while (cache.size > max) {

        cache.delete(
            cache.keys().next().value
        );
    }
}

// =============================
// UPTIME
// =============================

function getUptime() {

    let seconds = Math.floor(
        (Date.now() - startedAt) / 1000
    );

    const days = Math.floor(
        seconds / 86400
    );

    seconds %= 86400;

    const hours = Math.floor(
        seconds / 3600
    );

    seconds %= 3600;

    const minutes = Math.floor(
        seconds / 60
    );

    seconds %= 60;

    return `${days} hari ${hours} jam ` +
        `${minutes} menit ${seconds} detik`;
}

// =============================
// TAMPILAN MENU
// =============================

function getMenu(name, chatType) {

    const p = config.prefix;

    return `
╭━━〔 *${settings.name}* 〕━━╮
┃
┃ 👑 Halo, Owner ${name}!
┃ 🟢 Status : Online
┃ ⚙️ Versi : ${config.version}
┃ 💻 Server : Kali Linux
┃ 💬 Chat : ${chatType}
┃ 🔐 Access : OWNER ONLY
┃ 🧠 AI : ${settings.aiEnabled ? 'ON' : 'OFF'}
┃
╰━━━━━━━━━━━━━━━━╯

╭──「 👑 *OWNER MENU* 」
│ ◈ ${p}setname [nama]
│ ◈ ${p}setrules [aturan]
│ ◈ ${p}autoreply on/off
│ ◈ ${p}aistatus on/off
│ ◈ ${p}owner
│ ◈ ${p}status
╰────────────────

╭──「 🧠 *AI MENU* 」
│ ◈ ${p}ai [pertanyaan]
│ ◈ ${p}ai on
│ ◈ ${p}ai off
│ ◈ ${p}reset
│ ◈ ${p}translate [bahasa]: [teks]
╰────────────────

╭──「 🛡️ *SECURITY MENU* 」
│ ◈ ${p}hapus
│ ◈ ${p}del
│ ◈ ${p}delete
│ ◈ ${p}autodelete on/off
│ ◈ ${p}addword [kata]
│ ◈ ${p}delword [kata]
│ ◈ ${p}listword
│ ◈ ${p}antilink on/off
│ ◈ ${p}open
│ ◈ ${p}close
╰────────────────

╭──「 📂 *GENERAL MENU* 」
│ ◈ ${p}menu
│ ◈ ${p}ping
│ ◈ ${p}info
│ ◈ ${p}rules
│ ◈ ${p}time
│ ◈ ${p}uptime
│ ◈ ${p}privacy
│ ◈ ${p}help
╰────────────────

╭──「 📌 *SYSTEM* 」
│ AI : Google Gemini
│ Prefix : ${p}
│ Mode : Private & Group
│ Security : Owner Only
╰────────────────

© ${new Date().getFullYear()} ${settings.name}
`;
}

// =============================
// START WHATSAPP
// =============================

async function startBot() {

    const { state, saveCreds } =
        await useMultiFileAuthState(
            './session'
        );

    const sock = makeWASocket({

        auth: state,

        logger: pino({
            level: 'silent'
        }),

        markOnlineOnConnect: false,

        syncFullHistory: false
    });

    sock.ev.on(
        'creds.update',
        saveCreds
    );

    let reconnectScheduled = false;

    // =============================
    // KONEKSI WHATSAPP
    // =============================

    sock.ev.on(
        'connection.update',
        async update => {

            const {
                connection,
                lastDisconnect,
                qr
            } = update;

            if (qr) {

                console.log(
                    'Scan QR WhatsApp:'
                );

                qrcode.generate(qr, {
                    small: true
                });
            }

            if (connection === 'open') {

                console.log(`
================================
       MAKO GHOIB AI BOT
================================
Status      : ONLINE
Name        : ${settings.name}
Version     : ${config.version}
Owner       : ${config.ownerNumber}
Access      : OWNER ONLY
AI          : ${settings.aiEnabled}
Model       : ${model || 'Not configured'}
Auto Reply  : ${settings.autoReply}
================================
`);

                try {

                    const groups =
                        await sock
                        .groupFetchAllParticipating();

                    for (
                        const group of
                        Object.values(groups)
                    ) {

                        const active =
                            config.allowedGroups
                                .includes(group.id);

                        console.log(
                            active
                                ? '[AKTIF]'
                                : '[NONAKTIF]',
                            group.subject,
                            group.id
                        );
                    }

                } catch (error) {

                    console.error(
                        'Gagal membaca grup.'
                    );
                }
            }

            if (connection === 'close') {

                const status =
                    lastDisconnect?.error
                        ?.output?.statusCode;

                console.log(
                    'Koneksi terputus:',
                    status
                );

                const stopReasons = [

                    DisconnectReason.loggedOut,

                    DisconnectReason.connectionReplaced,

                    DisconnectReason.badSession,

                    DisconnectReason.forbidden

                ].filter(
                    item => item !== undefined
                );

                if (stopReasons.includes(status)) {

                    console.log(
                        'Periksa sesi WhatsApp.'
                    );

                    return;
                }

                if (!reconnectScheduled) {

                    reconnectScheduled = true;

                    setTimeout(
                        () => startBot()
                            .catch(console.error),
                        5000
                    );
                }
            }
        }
    );

    // =============================
    // MENERIMA PESAN
    // =============================

    sock.ev.on(
        'messages.upsert',
        async ({ messages, type }) => {

            if (type !== 'notify') return;

            for (const msg of messages) {

                try {

                    if (!msg.message) continue;

                    const jid =
                        msg.key.remoteJid;

                    if (!jid || !msg.key.id) {
                        continue;
                    }

                    const isGroup =
                        jid.endsWith('@g.us');

                    const isPrivate =
                        jid.endsWith(
                            '@s.whatsapp.net'
                        ) ||
                        jid.endsWith('@lid');

                    if (!isGroup && !isPrivate) {
                        continue;
                    }

                    if (
                        isGroup &&
                        !config.allowedGroups
                            .includes(jid)
                    ) {
                        continue;
                    }

                    if (
                        isPrivate &&
                        !config.privateChat
                    ) {
                        continue;
                    }

                    // Abaikan pesan lama

                    const timestamp =
                        Number(msg.messageTimestamp);

                    if (!Number.isFinite(timestamp)) {
                        continue;
                    }

                    if (
                        Math.abs(
                            Date.now() / 1000 -
                            timestamp
                        ) > 120
                    ) {
                        continue;
                    }

                    let content = msg.message;

                    // Membaca pesan sementara
                    // dan dokumen dengan caption

                    for (let i = 0; i < 3; i++) {

                        const inner =
                            content.ephemeralMessage
                                ?.message ||

                            content.documentWithCaptionMessage
                                ?.message;

                        if (!inner) break;

                        content = inner;
                    }

                    const text = (

                        content.conversation ||

                        content.extendedTextMessage
                            ?.text ||

                        content.imageMessage
                            ?.caption ||

                        content.videoMessage
                            ?.caption ||

                        content.documentMessage
                            ?.caption ||

                        ''

                    ).trim();

                    if (!text) continue;

                    const prefix = config.prefix;

                    const isCommand =
                        text.startsWith(prefix);

                    // Cegah bot membalas dirinya sendiri

                    if (
                        msg.key.fromMe &&
                        !isCommand
                    ) {
                        continue;
                    }

                    // =============================
                    // VERIFIKASI OWNER
                    // =============================

                    const owner =
                        await isOwner(sock, msg);

                    if (
                        msg.key.fromMe &&
                        !owner
                    ) {
                        continue;
                    }

                    const messageId =
                        `${jid}:${msg.key.id}`;

                    cleanCache(
                        seenMessages,
                        300000,
                        5000
                    );

                    if (
                        seenMessages.has(messageId)
                    ) {
                        continue;
                    }

                    seenMessages.set(
                        messageId,
                        Date.now()
                    );

                    const name =
                        msg.pushName || 'Teman';

                    const chatType =
                        isGroup
                            ? 'Grup'
                            : 'Pribadi';

                    const memoryId =
                        `${jid}:${config.ownerNumber}`;

                    const line = isCommand

                        ? text.slice(prefix.length)
                            .trim()

                        : '';

                    const command =
                        line.split(/\s+/)[0]
                            .toLowerCase();

                    const args =
                        line.slice(command.length)
                            .trim();

                    // Semua balasan diawali label
                    // agar bukan perintah baru

                    const send = async reply => {

                        const output =
                            `🤖 *${settings.name}*\n\n` +
                            String(reply);

                        await sock.sendMessage(

                            jid,

                            {
                                text: output.slice(
                                    0, 12000
                                )
                            },

                            {
                                quoted: msg
                            }
                        );
                    };

                    // =============================
                    // MODERASI OTOMATIS
                    // =============================

                    if (isGroup) {

                        const removed =
                            await autoModeration({

                                sock,
                                msg,
                                jid,
                                text,
                                owner
                            });

                        if (removed) continue;
                    }

                    // =============================
                    // AKSES NON-OWNER
                    // =============================

                    if (!owner) {

                        cleanCache(
                            lastReply,
                            600000,
                            1000
                        );

                        const key =
                            `guest:${jid}`;

                        const last =
                            lastReply.get(key) || 0;

                        const now = Date.now();

                        if (isCommand) {

                            // Batasi penolakan agar
                            // tidak menimbulkan spam

                            if (now - last >= 60000) {

                                lastReply.set(
                                    key, now
                                );

                                await send(`
🔒 *ACCESS DENIED*

Maaf, perintah ini hanya dapat
digunakan oleh owner bot.

Silakan hubungi admin.
`);
                            }

                            continue;
                        }

                        if (
                            isPrivate &&
                            settings.autoReply &&
                            now - last >= 300000
                        ) {

                            lastReply.set(
                                key, now
                            );

                            await send(`
Halo, ${name}! 👋

Terima kasih telah menghubungi kami.

Bot ini menggunakan sistem
akses khusus owner.

Ini adalah pesan otomatis.
`);
                        }

                        continue;
                    }

                    // =============================
                    // LOG OWNER
                    // =============================

                    if (isCommand) {

                        console.log(
                            '[OWNER VERIFIED]',
                            command,
                            chatType
                        );
                    }

                    // =============================
                    // FUNGSI AI
                    // =============================

                    const aiReply = async question => {

                        if (!settings.aiEnabled) {

                            await send(
                                '⚠️ AI dinonaktifkan.'
                            );

                            return;
                        }

                        if (
                            isGroup &&
                            !config.groupAI
                        ) {

                            await send(
                                'AI grup dinonaktifkan.'
                            );

                            return;
                        }

                        try {

                            await sock
                                .sendPresenceUpdate(
                                    'composing',
                                    jid
                                );

                        } catch {}

                        try {

                            const answer =
                                await askAI(
                                    memoryId,
                                    question
                                );

                            await send(answer);

                        } finally {

                            try {

                                await sock
                                    .sendPresenceUpdate(
                                        'paused',
                                        jid
                                    );

                            } catch {}
                        }
                    };

                    // =============================
                    // CHAT OWNER TANPA PREFIX
                    // =============================

                    if (!isCommand) {

                        if (
                            isPrivate &&
                            privateAI.has(jid) &&
                            !msg.key.fromMe
                        ) {

                            await aiReply(text);
                        }

                        continue;
                    }

                    // =============================
                    // PERINTAH MODERASI
                    // =============================

                    const handled =
                        await handleModeration({

                            sock,
                            msg,
                            jid,
                            isGroup,
                            content,
                            command,
                            args,
                            send
                        });

                    if (handled) continue;

                    // =============================
                    // DAFTAR PERINTAH OWNER
                    // =============================

                    switch (command) {

                        case 'menu':
                        case 'help':

                            await send(
                                getMenu(
                                    name,
                                    chatType
                                )
                            );

                            break;

                        // =========================
                        // GANTI NAMA BOT
                        // =========================

                        case 'setname':

                            if (
                                !args ||
                                args.length > 60 ||
                                /[\r\n]/.test(args)
                            ) {

                                await send(
                                    'Contoh: .setname ' +
                                    'MAKO GHOIB OFFICIAL'
                                );

                                break;
                            }

                            settings.name = args;

                            saveSettings();

                            await send(
                                '✅ Nama menu bot diubah:\n' +
                                settings.name
                            );

                            break;

                        // =========================
                        // GANTI PERATURAN
                        // =========================

                        case 'setrules':

                            if (!isGroup) {

                                await send(
                                    'Perintah khusus grup.'
                                );

                                break;
                            }

                            if (
                                !args ||
                                args.length > 2000
                            ) {

                                await send(
                                    'Masukkan aturan grup. ' +
                                    'Maksimal 2000 karakter.'
                                );

                                break;
                            }

                            settings.rules[jid] =
                                args.replace(
                                    /\|/g,
                                    '\n'
                                );

                            saveSettings();

                            await send(
                                '✅ Peraturan diperbarui.'
                            );

                            break;

                        // =========================
                        // AUTO REPLY ON/OFF
                        // =========================

                        case 'autoreply': {

                            const mode =
                                args.toLowerCase();

                            if (
                                !['on', 'off']
                                    .includes(mode)
                            ) {

                                await send(
                                    'Gunakan .autoreply on/off'
                                );

                                break;
                            }

                            settings.autoReply =
                                mode === 'on';

                            saveSettings();

                            await send(
                                '✅ Auto Reply: ' +
                                mode.toUpperCase()
                            );

                            break;
                        }

                        // =========================
                        // AI GLOBAL ON/OFF
                        // =========================

                        case 'aistatus': {

                            const mode =
                                args.toLowerCase();

                            if (
                                !['on', 'off']
                                    .includes(mode)
                            ) {

                                await send(
                                    'Gunakan .aistatus on/off'
                                );

                                break;
                            }

                            settings.aiEnabled =
                                mode === 'on';

                            if (
                                !settings.aiEnabled
                            ) {
                                privateAI.clear();
                            }

                            saveSettings();

                            await send(
                                '🧠 AI Global: ' +
                                mode.toUpperCase()
                            );

                            break;
                        }

                        // =========================
                        // CHAT AI
                        // =========================

                        case 'ai': {

                            const mode =
                                args.toLowerCase();

                            if (mode === 'on') {

                                if (
                                    !isPrivate ||
                                    msg.key.fromMe
                                ) {

                                    await send(
                                        'Mode percakapan otomatis ' +
                                        'memerlukan chat pribadi ' +
                                        'dari akun owner terpisah.'
                                    );

                                    break;
                                }

                                if (
                                    !settings.aiEnabled ||
                                    !config.aiEnabled
                                ) {

                                    await send(
                                        'AI sedang dinonaktifkan.'
                                    );

                                    break;
                                }

                                privateAI.add(jid);

                                await send(`
🧠 *MODE AI AKTIF*

Sekarang owner dapat mengobrol
tanpa menggunakan prefix.

Pesan dikirim ke Google Gemini.
Jangan kirim informasi rahasia.

Ketik .ai off untuk berhenti.
`);

                                break;
                            }

                            if (mode === 'off') {

                                privateAI.delete(jid);

                                await send(
                                    '✅ Mode AI otomatis OFF.'
                                );

                                break;
                            }

                            if (!args) {

                                await send(
                                    'Contoh: .ai Jelaskan Python'
                                );

                                break;
                            }

                            await aiReply(args);

                            break;
                        }

                        case 'translate':

                            if (!args.includes(':')) {

                                await send(
                                    'Contoh:\n' +
                                    '.translate Inggris: Halo'
                                );

                                break;
                            }

                            await aiReply(
                                'Terjemahkan teks sesuai ' +
                                'bahasa tujuan: ' + args
                            );

                            break;

                        case 'reset':

                            await send(
                                resetMemory(memoryId)

                                    ? '✅ Memori AI lokal direset.'

                                    : '⏳ Tunggu AI selesai.'
                            );

                            break;

                        // =========================
                        // GENERAL MENU
                        // =========================

                        case 'ping':

                            await send(`
🏓 PONG!

Status: Online
Access: Owner Verified
`);

                            break;

                        case 'info':

                            if (isGroup) {

                                const group =
                                    await sock
                                        .groupMetadata(jid);

                                await send(`
📋 *INFORMASI GRUP*

Nama: ${group.subject}
Anggota: ${group.participants.length}
`);

                            } else {

                                await send(`
📋 *INFORMASI BOT*

Nama: ${settings.name}
Versi: ${config.version}
AI: Google Gemini
Access: Owner Only
`);

                            }

                            break;

                        case 'rules':

                            await send(
                                settings.rules[jid] ||
                                config.defaultRules
                            );

                            break;

                        case 'owner':

                            await send(`
👑 *SUPER ADMIN*

Nama: ${config.owner}
Nomor: +${config.ownerNumber}
Hak Akses: Full Owner
`);

                            break;

                        case 'time':

                            await send(
                                new Date().toLocaleString(
                                    'id-ID',
                                    {
                                        timeZone:
                                            config.timezone
                                    }
                                )
                            );

                            break;

                        case 'uptime':

                            await send(
                                '⏱️ ' + getUptime()
                            );

                            break;

                        case 'status':

                            await send(`
📊 *SYSTEM STATUS*

Nama: ${settings.name}
Versi: ${config.version}
WhatsApp: ONLINE
Owner: VERIFIED
AI: ${settings.aiEnabled ? 'ON' : 'OFF'}
Model: ${model || 'Not configured'}
Auto Reply: ${settings.autoReply ? 'ON' : 'OFF'}
Node.js: ${process.version}
Uptime: ${getUptime()}
`);

                            break;

                        case 'privacy':

                            await send(`
🔐 *PRIVASI BOT*

Perintah AI hanya untuk owner.
Pertanyaan AI dikirim ke Gemini.
Memori AI disimpan sementara di RAM.

Moderasi kata dilakukan secara lokal.

Jangan kirim password, OTP,
API Key atau informasi rahasia.
`);

                            break;

                        default:

                            await send(
                                '❌ Perintah tidak ditemukan.\n' +
                                'Ketik .menu'
                            );

                            break;
                    }

                } catch (error) {

                    console.error(
                        'MESSAGE ERROR:',
                        error.name,
                        error.code || ''
                    );
                }
            }
        }
    );
}

startBot().catch(console.error);

