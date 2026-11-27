
import OpenAI from 'openai';
import config from './config.js';

const client = process.env.OPENAI_API_KEY
    ? new OpenAI({
        apiKey: process.env.OPENAI_API_KEY,
        timeout: 45000,
        maxRetries: 0
    })
    : null;

export const model =
    process.env.OPENAI_MODEL || 'gpt-6.1-terra';

// Penyimpanan sementara dalam RAM

const memories = new Map();
const cooldowns = new Map();
const processing = new Set();

let requestTimes = [];

// ==========================
// MEMBERSIHKAN MEMORI
// ==========================

function cleanMemory() {

    const now = Date.now();

    const maxAge =
        config.memoryMinutes * 60 * 1000;

    for (const [key, value] of memories) {

        if (now - value.updatedAt > maxAge) {
            memories.delete(key);
        }
    }

    for (const [key, value] of cooldowns) {

        if (now - value > maxAge) {
            cooldowns.delete(key);
        }
    }

    requestTimes = requestTimes.filter(
        time => now - time < 3600000
    );
}

// ==========================
// RESET PERCAKAPAN
// ==========================

export function resetMemory(chatId) {

    if (processing.has(chatId)) {
        return false;
    }

    memories.delete(chatId);

    return true;
}

// ==========================
// SISTEM AI UTAMA
// ==========================

export async function askAI(chatId, question) {

    if (!config.aiEnabled) {
        return '⚠️ Fitur AI sedang dinonaktifkan.';
    }

    if (!client) {
        return '⚠️ API Key AI belum dikonfigurasi.';
    }

    cleanMemory();

    const text = String(question).trim();

    if (!text) {
        return 'Silakan masukkan pertanyaan.';
    }

    if (text.length > config.maxInputLength) {

        return '⚠️ Pertanyaan terlalu panjang. ' +
            'Maksimal ' +
            config.maxInputLength +
            ' karakter.';
    }

    if (processing.has(chatId)) {

        return '⏳ Pertanyaan sebelumnya ' +
            'masih diproses.';
    }

    const now = Date.now();

    const last =
        cooldowns.get(chatId) || 0;

    if (now - last < config.aiCooldown) {

        return '⏳ Tunggu beberapa detik ' +
            'sebelum bertanya lagi.';
    }

    if (
        requestTimes.length >=
        config.maxRequestsPerHour
    ) {

        return '⚠️ Batas penggunaan AI ' +
            'sementara tercapai. Coba lagi nanti.';
    }

    if (processing.size >= 3) {

        return '⏳ AI sedang sibuk. ' +
            'Silakan coba lagi nanti.';
    }

    processing.add(chatId);

    cooldowns.set(chatId, now);

    requestTimes.push(now);

    try {

        const oldMemory =
            memories.get(chatId)?.messages || [];

        const messages = [
            ...oldMemory,
            {
                role: 'user',
                content: text
            }
        ];

        const response =
            await client.responses.create({

                model: model,

                instructions: config.systemPrompt,

                input: messages,

                max_output_tokens:
                    config.maxOutputTokens,

                store: false
            });

        const answer =
            response.output_text?.trim();

        if (!answer) {

            return '⚠️ AI belum menghasilkan ' +
                'jawaban. Silakan coba lagi.';
        }

        messages.push({
            role: 'assistant',
            content: answer
        });

        // Maksimal 100 percakapan dalam RAM

        if (
            !memories.has(chatId) &&
            memories.size >= 100
        ) {

            const oldest =
                memories.keys().next().value;

            memories.delete(oldest);
        }

        memories.delete(chatId);

        memories.set(chatId, {

            messages: messages.slice(
                -config.maxHistory
            ),

            updatedAt: Date.now()
        });

        return answer;

    } catch (error) {

        console.error(
            'AI Error:',
            error.status || error.code || 'UNKNOWN'
        );

        if (error.status === 401) {

            return '❌ API Key AI tidak valid.';
        }

        if (
            error.code === 'insufficient_quota'
        ) {

            return '⚠️ Saldo atau kuota API ' +
                'tidak mencukupi.';
        }

        if (error.status === 429) {

            return '⚠️ Batas permintaan API ' +
                'tercapai. Coba lagi nanti.';
        }

        if (
            error.status === 403 ||
            error.status === 404
        ) {

            return '⚠️ Model AI belum tersedia ' +
                'untuk akun ini.';
        }

        return '⚠️ AI sedang mengalami gangguan. ' +
            'Silakan coba kembali.';

    } finally {

        processing.delete(chatId);
    }
}

