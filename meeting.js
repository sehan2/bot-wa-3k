
import fs from 'node:fs';

import {
    randomUUID
} from 'node:crypto';

import {
    groupPermissions
} from './security.js';

// ==========================================
// MEETING SCHEDULER
// MAKO GHOIB AI
// ==========================================

const DB = new URL(
    './meetings.json',
    import.meta.url
);

const TMP = new URL(
    './meetings.tmp',
    import.meta.url
);

const HOUR = 3600000;

const ZONE = 'Asia/Jakarta';

const inFlight = new Set();

const retryAt = new Map();

export const meetingCommands = new Set([
    'rapat',
    'listrapat',
    'batalrapat'
]);

// ==========================================
// DATABASE
// ==========================================

let meetings = [];

try {

    meetings = JSON.parse(
        fs.readFileSync(DB, 'utf8')
    );

    if (!Array.isArray(meetings)) {

        throw new Error(
            'meetings.json tidak valid'
        );
    }

} catch (err) {

    if (err.code !== 'ENOENT') {
        throw err;
    }
}

function save(next) {

    fs.writeFileSync(
        TMP,
        JSON.stringify(next, null, 2),
        { mode: 0o600 }
    );

    fs.renameSync(TMP, DB);

    meetings = next;
}

// ==========================================
// FORMAT TANGGAL
// ==========================================

function date(ts) {

    return new Intl.DateTimeFormat(
        'id-ID',
        {
            timeZone: ZONE,
            weekday: 'long',
            day: 'numeric',
            month: 'long',
            year: 'numeric'
        }
    ).format(ts);
}

// ==========================================
// FORMAT JAM
// ==========================================

function time(ts) {

    return new Intl.DateTimeFormat(
        'id-ID',
        {
            timeZone: ZONE,
            hour: '2-digit',
            minute: '2-digit',
            hourCycle: 'h23'
        }
    ).format(ts) + ' WIB';
}

// ==========================================
// PARSING TANGGAL
// ==========================================

function parseDate(input) {

    const m = input.trim().match(
        /^(besok|\d{2}-\d{2}-\d{4})\s+(\d{2}):(\d{2})$/i
    );

    if (
        !m ||
        +m[2] > 23 ||
        +m[3] > 59
    ) return null;

    const isoDate =

        m[1].toLowerCase() === 'besok'

            ? new Date(
                Date.now() + 31 * HOUR
            ).toISOString().slice(0, 10)

            : m[1]
                .split('-')
                .reverse()
                .join('-');

    const iso =
        `${isoDate}T${m[2]}:${m[3]}:00`;

    const ts =
        Date.parse(iso + '+07:00');

    return (

        Number.isFinite(ts) &&

        new Date(
            ts + 7 * HOUR
        ).toISOString().slice(0, 19) === iso

    ) ? ts : null;
}

// ==========================================
// FORMAT INFORMASI RAPAT
// ==========================================

function details(m) {

    return `*Agenda:* ${m.title}\n` +
        `*Tanggal:* ${date(m.timestamp)}\n` +
        `*Waktu:* ${time(m.timestamp)}\n` +
        `*Lokasi:* ${m.location}`;
}

// ==========================================
// COMMAND HANDLER
// ==========================================

export async function handleMeeting({
    sock,
    msg,
    jid,
    isGroup,
    owner,
    command,
    args,
    send
}) {

    if (!meetingCommands.has(command)) {
        return false;
    }

    if (!owner || !isGroup) {

        await send(
            'Perintah rapat khusus owner di grup.'
        );

        return true;
    }

    const p = await groupPermissions(
        sock,
        jid,
        msg
    );

    if (
        !p.senderAdmin ||
        !p.botAdmin
    ) {

        await send(
            'Owner dan bot harus menjadi admin grup.'
        );

        return true;
    }

    const now = Date.now();

    const active = meetings.filter(

        m =>
            m.groupId === jid &&
            !m.cancelled &&
            m.timestamp > now
    );

    // ======================================
    // BUAT RAPAT
    // ======================================

    if (command === 'rapat') {

        const help = `
📅 *BUAT JADWAL RAPAT*

Format:
.rapat tanggal jam | agenda | lokasi

*Contoh:*

.rapat besok 19:00 | Rapat koordinasi | Mako

Tanggal juga bisa ditulis DD-MM-YYYY.

Pengingat otomatis 60 menit sebelum rapat.
`;

        if (!args) {

            await send(help);

            return true;
        }

        const parts = args
            .split('|')
            .map(s => s.trim());

        const [
            input,
            title,
            loc = 'Belum ditentukan'
        ] = parts;

        if (
            parts.length < 2 ||
            parts.length > 3 ||
            !title ||
            title.length > 300 ||
            loc.length > 300
        ) {

            await send(help);

            return true;
        }

        const ts = parseDate(input);

        if (
            ts === null ||
            ts - now <= HOUR
        ) {

            await send(
                'Tanggal/jam tidak valid atau rapat dimulai ' +
                'dalam 60 menit. Buat jadwal lebih awal.'
            );

            return true;
        }

        if (active.length >= 10) {

            await send(
                'Maksimal 10 jadwal aktif per grup.'
            );

            return true;
        }

        if (
            meetings.some(
                m =>
                    m.groupId === jid &&
                    now - m.createdAt < 60000
            )
        ) {

            await send(
                'Tunggu 1 menit sebelum membuat pengumuman baru.'
            );

            return true;
        }

        let id;

        do {

            id = randomUUID()
                .slice(0, 8)
                .toUpperCase();

        } while (
            meetings.some(
                m => m.id === id
            )
        );

        const m = {

            id,

            groupId: jid,

            groupName: p.group.subject,

            title,

            location:
                loc || 'Belum ditentukan',

            timestamp: ts,

            reminderAt: ts - HOUR,

            reminded: false,

            cancelled: false,

            createdAt: now
        };

        save([
            ...meetings,
            m
        ]);

        await send(`
📢 *PENGUMUMAN*

${details(m)}

Mohon hadir tepat waktu.

🔔 *Pengingat:* ${date(m.reminderAt)}, ${time(m.reminderAt)}

ID: ${m.id}
`);

        return true;
    }

    // ======================================
    // LIST RAPAT
    // ======================================

    if (command === 'listrapat') {

        active.sort(
            (a, b) =>
                a.timestamp - b.timestamp
        );

        await send(

            active.length

                ? '📅 *DAFTAR RAPAT*\n\n' +

                    active.map(
                        (m, i) =>

                            `${i + 1}. *${m.title}*\n` +

                            `${date(m.timestamp)}\n` +

                            `${time(m.timestamp)} | ${m.location}\n` +

                            `ID: ${m.id}\n` +

                            `Pengingat: ${m.reminded

                                ? 'Sudah dikirim'

                                : date(m.reminderAt) +
                                    ', ' +
                                    time(m.reminderAt)}`
                    ).join('\n\n')

                : '📅 Belum ada jadwal rapat aktif.'
        );

        return true;
    }

    // ======================================
    // BATALKAN RAPAT
    // ======================================

    const m = active.find(
        x => x.id === args.trim().toUpperCase()
    );

    if (!m) {

        await send(
            'Jadwal tidak ditemukan.\n' +
            'Gunakan .listrapat untuk melihat ID.'
        );

        return true;
    }

    if (inFlight.has(m.id)) {

        await send(
            'Pengingat sedang dikirim. Coba kembali sesudahnya.'
        );

        return true;
    }

    save(

        meetings.map(
            x => x.id === m.id

                ? {
                    ...x,
                    cancelled: true
                }

                : x
        )
    );

    retryAt.delete(m.id);

    await send(`
🚫 *RAPAT DIBATALKAN*

${details(m)}

Pengingat otomatis dihentikan.
`);

    return true;
}

// ==========================================
// AUTO REMINDER
// ==========================================

export function startMeetingScheduler(
    sock,
    getBotName = () => 'MAKO GHOIB AI'
) {

    let stopped = false;

    let checking = false;

    async function check() {

        if (stopped || checking) {
            return;
        }

        checking = true;

        try {

            for (
                const id of meetings.map(m => m.id)
            ) {

                if (stopped) break;

                const m = meetings.find(
                    x => x.id === id
                );

                const now = Date.now();

                if (

                    !m ||

                    m.cancelled ||

                    m.reminded ||

                    now < m.reminderAt ||

                    now >= m.timestamp ||

                    inFlight.has(id) ||

                    now < (retryAt.get(id) || 0)

                ) continue;

                inFlight.add(id);

                try {

                    const minutes =
                        Math.ceil(
                            (m.timestamp - now) / 60000
                        );

                    await sock.sendMessage(

                        m.groupId,

                        {
                            text: `🤖 *${getBotName()}*

⏰ *PENGINGAT RAPAT*

Rapat akan dimulai dalam *${minutes} menit*.

${details(m)}

Mohon persiapkan diri dan hadir tepat waktu.`
                        }
                    );

                    save(

                        meetings.map(
                            x => x.id === id

                                ? {
                                    ...x,
                                    reminded: true,
                                    remindedAt: Date.now()
                                }

                                : x
                        )
                    );

                    retryAt.delete(id);

                    console.log(
                        '[MEETING REMINDER SENT]',
                        id
                    );

                } catch (err) {

                    retryAt.set(
                        id,
                        Date.now() + 60000
                    );

                    console.error(
                        '[MEETING REMINDER ERROR]',
                        err.name,
                        err.code || ''
                    );

                } finally {

                    inFlight.delete(id);
                }
            }

        } finally {

            checking = false;
        }
    }

    const run = () =>

        check().catch(
            err => console.error(
                '[SCHEDULER ERROR]',
                err.name
            )
        );

    const timer = setInterval(
        run,
        10000
    );

    run();

    return () => {

        stopped = true;

        clearInterval(timer);
    };
}
