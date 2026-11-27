
import { jidNormalizedUser } from 'baileys';
import config from './config.js';

export function normalizeJid(id) {

    if (
        typeof id !== 'string' ||
        !id.includes('@')
    ) {
        return '';
    }

    return jidNormalizedUser(id);
}

export function sameUser(a, b) {

    const first = a.map(normalizeJid)
        .filter(Boolean);

    const second = b.map(normalizeJid)
        .filter(Boolean);

    return first.some(
        id => second.includes(id)
    );
}

export function memberIds(member) {

    return [
        member?.id,
        member?.lid,
        member?.phoneNumber
    ];
}

// Mendapatkan identitas pengirim asli

export function senderIds(sock, msg) {

    if (msg.key.fromMe) {

        return [
            sock.user?.id,
            sock.user?.lid
        ];
    }

    const jid = msg.key.remoteJid;

    if (jid?.endsWith('@g.us')) {

        return [
            msg.key.participant,
            msg.key.participantAlt
        ];
    }

    return [
        jid,
        msg.key.remoteJidAlt
    ];
}

// =============================
// VERIFIKASI OWNER
// =============================

export async function isOwner(sock, msg) {

    const ownerJid =
        config.ownerNumber +
        '@s.whatsapp.net';

    const ids = senderIds(sock, msg);

    if (sameUser(ids, [ownerJid])) {
        return true;
    }

    // Mendukung identitas WhatsApp LID

    const mapping =
        sock.signalRepository?.lidMapping;

    for (const rawId of ids) {

        const id = normalizeJid(rawId);

        if (!id.endsWith('@lid')) {
            continue;
        }

        try {

            const pn =
                await mapping?.getPNForLID(id);

            if (sameUser([pn], [ownerJid])) {
                return true;
            }

            const ownerLid =
                await mapping?.getLIDForPN(
                    ownerJid
                );

            if (
                sameUser(
                    [ownerLid],
                    [id]
                )
            ) {
                return true;
            }

        } catch {

            // Tolak jika identitas
            // tidak dapat dipastikan
        }
    }

    // Verifikasi tambahan melalui metadata grup

    const jid = msg.key.remoteJid;

    if (jid?.endsWith('@g.us')) {

        try {

            const group =
                await sock.groupMetadata(jid);

            const member =
                group.participants.find(
                    p => sameUser(
                        memberIds(p),
                        ids
                    )
                );

            if (
                member &&
                sameUser(
                    memberIds(member),
                    [ownerJid]
                )
            ) {
                return true;
            }

        } catch {}
    }

    return false;
}

// =============================
// VERIFIKASI ADMIN GRUP
// =============================

export function isAdmin(member) {

    return member?.admin === 'admin' ||
        member?.admin === 'superadmin' ||
        member?.isAdmin === true ||
        member?.isSuperAdmin === true;
}

export async function groupPermissions(
    sock,
    jid,
    msg
) {

    const group =
        await sock.groupMetadata(jid);

    const botIds = [
        sock.user?.id,
        sock.user?.lid
    ];

    const sender = group.participants.find(
        member => sameUser(
            memberIds(member),
            senderIds(sock, msg)
        )
    );

    const bot = group.participants.find(
        member => sameUser(
            memberIds(member),
            botIds
        )
    );

    return {
        group,
        sender,
        bot,
        senderFound: Boolean(sender),
        senderAdmin: isAdmin(sender),
        botAdmin: isAdmin(bot)
    };
}
