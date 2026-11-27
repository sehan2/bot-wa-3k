
import fs from 'node:fs';

import {
    sameUser,
    memberIds,
    isOwner,
    groupPermissions
} from './security.js';

const DB = new URL(
    './moderation.json',
    import.meta.url
);

let database = {};

try {

    database = JSON.parse(
        fs.readFileSync(DB, 'utf8')
    );

} catch (error) {

    if (error.code !== 'ENOENT') {
        throw error;
    }
}

const lastWarning = new Map();

// =============================
// DATABASE
// =============================

function saveDatabase() {

    const temp = new URL(
        './moderation.tmp',
        import.meta.url
    );

    fs.writeFileSync(
        temp,
        JSON.stringify(database, null, 2),
        { mode: 0o600 }
    );

    fs.renameSync(temp, DB);
}

function getSettings(jid) {

    if (!database[jid]) {

        database[jid] = {
            enabled: false,
            antiLink: false,
            words: []
        };
    }

    return database[jid];
}

// =============================
// FILTER KATA
// =============================

function normalizeText(text) {

    return String(text)
        .normalize('NFKC')
        .toLowerCase()
        .replace(/[\u200B-\u200D\uFEFF]/g, '')
        .replace(/[^\p{L}\p{N}]+/gu, ' ')
        .trim();
}

function containsWord(text, word) {

    const message =
        ' ' + normalizeText(text) + ' ';

    const keyword = normalizeText(word);

    if (!keyword) return false;

    return message.includes(
        ' ' + keyword + ' '
    );
}

// =============================
// PERINTAH MODERASI
// =============================

export const moderationCommands =
    new Set([
        'hapus',
        'del',
        'delete',
        'autodelete',
        'addword',
        'delword',
        'listword',
        'antilink',
        'open',
        'close'
    ]);

export async function handleModeration({

    sock,
    msg,
    jid,
    isGroup,
    content,
    command,
    args,
    send

}) {

    if (!moderationCommands.has(command)) {
        return false;
    }

    // Pemeriksaan owner tambahan

    if (!(await isOwner(sock, msg))) {

        await send(
            '🔒 Perintah khusus owner bot.'
        );

        return true;
    }

    if (!isGroup) {

        await send(
            '⚠️ Perintah ini khusus grup.'
        );

        return true;
    }

    const settings = getSettings(jid);

    // =============================
    // HAPUS PESAN MANUAL
    // =============================

    switch (command) {

        case 'hapus':
        case 'del':
        case 'delete': {

            const permission =
                await groupPermissions(
                    sock, jid, msg
                );

            if (!permission.senderAdmin) {

                await send(
                    '⚠️ Owner harus menjadi admin grup.'
                );

                return true;
            }

            if (!permission.botAdmin) {

                await send(
                    '⚠️ Bot belum menjadi admin grup.'
                );

                return true;
            }

            const context =
                content.extendedTextMessage
                    ?.contextInfo;

            if (
                !context?.quotedMessage ||
                !context?.stanzaId ||
                !context?.participant
            ) {

                await send(
                    '📌 Reply pesan yang ingin ' +
                    'dihapus menggunakan .hapus'
                );

                return true;
            }

            if (
                context.remoteJid &&
                context.remoteJid !== jid
            ) {

                await send(
                    '❌ Pesan berasal dari chat lain.'
                );

                return true;
            }

            const fromMe = sameUser(
                [context.participant],
                [
                    sock.user?.id,
                    sock.user?.lid,
                    ...memberIds(permission.bot)
                ]
            );

            await sock.sendMessage(jid, {

                delete: {
                    remoteJid: jid,
                    fromMe,
                    id: context.stanzaId,
                    participant:
                        context.participant
                }
            });

            await send(
                '✅ Permintaan hapus pesan dikirim.'
            );

            return true;
        }

        // =============================
        // AUTO DELETE
        // =============================

        case 'autodelete': {

            const mode = args.toLowerCase();

            if (!['on', 'off'].includes(mode)) {

                await send(
                    'Gunakan .autodelete on/off'
                );

                return true;
            }

            if (mode === 'on') {

                const permission =
                    await groupPermissions(
                        sock, jid, msg
                    );

                if (
                    !permission.botAdmin ||
                    !permission.senderAdmin
                ) {

                    await send(
                        '⚠️ Owner dan bot harus ' +
                        'menjadi admin grup.'
                    );

                    return true;
                }
            }

            settings.enabled = mode === 'on';

            saveDatabase();

            await send(
                '🛡️ AUTO DELETE: ' +
                (settings.enabled
                    ? 'ON ✅'
                    : 'OFF ❌')
            );

            return true;
        }

        // =============================
        // TAMBAH KATA TERLARANG
        // =============================

        case 'addword': {

            const word = normalizeText(args);

            if (!word || word.length > 100) {

                await send(
                    'Contoh: .addword judi online'
                );

                return true;
            }

            if (settings.words.includes(word)) {

                await send(
                    '⚠️ Kata sudah terdaftar.'
                );

                return true;
            }

            if (settings.words.length >= 100) {

                await send(
                    '⚠️ Maksimal 100 kata.'
                );

                return true;
            }

            settings.words.push(word);

            saveDatabase();

            await send(
                `✅ Kata "${word}" ditambahkan.`
            );

            return true;
        }

        // =============================
        // HAPUS KATA TERLARANG
        // =============================

        case 'delword': {

            const word = normalizeText(args);

            if (!settings.words.includes(word)) {

                await send(
                    '❌ Kata tidak ditemukan.'
                );

                return true;
            }

            settings.words =
                settings.words.filter(
                    item => item !== word
                );

            saveDatabase();

            await send(
                `✅ Kata "${word}" dihapus dari filter.`
            );

            return true;
        }

        // =============================
        // DAFTAR KATA TERLARANG
        // =============================

        case 'listword': {

            const words = settings.words.length

                ? settings.words.map(
                    (word, i) =>
                        `${i + 1}. ${word}`
                ).join('\n')

                : 'Belum ada kata terlarang.';

            await send(`
🛡️ *DATABASE MODERASI*

Auto Delete: ${settings.enabled ? 'ON' : 'OFF'}
Anti Link: ${settings.antiLink ? 'ON' : 'OFF'}
Jumlah kata: ${settings.words.length}

${words}
`);

            return true;
        }

        // =============================
        // ANTI LINK
        // =============================

        case 'antilink': {

            const mode = args.toLowerCase();

            if (!['on', 'off'].includes(mode)) {

                await send(
                    'Gunakan .antilink on/off'
                );

                return true;
            }

            settings.antiLink = mode === 'on';

            saveDatabase();

            await send(
                '🔗 ANTI LINK: ' +
                (settings.antiLink ? 'ON' : 'OFF') +
                '\nAuto Delete harus aktif.'
            );

            return true;
        }

        // =============================
        // BUKA / TUTUP GRUP
        // =============================

        case 'open':
        case 'close': {

            const permission =
                await groupPermissions(
                    sock, jid, msg
                );

            if (
                !permission.botAdmin ||
                !permission.senderAdmin
            ) {

                await send(
                    '⚠️ Owner dan bot harus ' +
                    'menjadi admin grup.'
                );

                return true;
            }

            await sock.groupSettingUpdate(
                jid,
                command === 'open'
                    ? 'not_announcement'
                    : 'announcement'
            );

            await send(
                command === 'open'

                    ? '🔓 Grup telah dibuka.'

                    : '🔒 Grup ditutup. ' +
                      'Hanya admin yang dapat mengirim pesan.'
            );

            return true;
        }
    }

    return false;
}

// =============================
// MODERASI OTOMATIS
// =============================

export async function autoModeration({

    sock,
    msg,
    jid,
    text,
    owner

}) {

    if (!jid.endsWith('@g.us')) {
        return false;
    }

    // Lindungi owner dan akun bot

    if (owner || msg.key.fromMe) {
        return false;
    }

    const settings = getSettings(jid);

    if (!settings.enabled) {
        return false;
    }

    const forbiddenWord =
        settings.words.find(
            word => containsWord(text, word)
        );

    const forbiddenLink =
        settings.antiLink &&
        /(?:^|[^\w.-])(?:https?:\/\/)?chat\.whatsapp\.com\/[a-z0-9_-]+/i
            .test(text);

    if (!forbiddenWord && !forbiddenLink) {
        return false;
    }

    const permission =
        await groupPermissions(
            sock, jid, msg
        );

    // Jangan menghapus jika identitas
    // pengirim belum dapat dipastikan

    if (!permission.senderFound) {
        return false;
    }

    // Lindungi admin grup

    if (permission.senderAdmin) {
        return false;
    }

    if (!permission.botAdmin) {

        console.log(
            'Bot bukan admin grup.'
        );

        return false;
    }

    if (!msg.key.id || !msg.key.participant) {
        return false;
    }

    const reason = forbiddenLink

        ? 'Tautan undangan grup'

        : 'Kata terlarang';

    try {

        await sock.sendMessage(jid, {
            delete: msg.key
        });

        console.log(
            '[AUTO DELETE]',
            reason
        );

    } catch (error) {

        console.error(
            'AUTO DELETE ERROR:',
            error.message
        );

        return true;
    }

    const now = Date.now();

    const last =
        lastWarning.get(jid) || 0;

    if (now - last >= 30000) {

        lastWarning.set(jid, now);

        await sock.sendMessage(jid, {

            text: `
╭──「 🛡️ *MAKO GHOIB SECURITY* 」
│
│ ⚠️ Pelanggaran terdeteksi!
│ Alasan: ${reason}
│ Tindakan: Permintaan hapus pesan
│
╰────────────────

Harap patuhi peraturan grup.
`
        });
    }

    return true;
}
