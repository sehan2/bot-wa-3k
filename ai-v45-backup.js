
import config from './config.js';

const apiKey = process.env.GEMINI_API_KEY;

export const model =
    process.env.GEMINI_MODEL;

const memories = new Map();
const cooldown = new Map();
const processing = new Set();

let requests = [];
let blockedUntil = 0;

export function resetMemory(id) {

    if (processing.has(id)) {
        return false;
    }

    memories.delete(id);

    return true;
}

export async function askAI(id, question) {

    if (!config.aiEnabled) {
        return '⚠️ AI dinonaktifkan.';
    }

    if (!apiKey || !model) {
        return '⚠️ Konfigurasi Gemini belum lengkap.';
    }

    const text = String(question).trim();

    if (!text) {
        return 'Masukkan pertanyaan terlebih dahulu.';
    }

    if (text.length > 2000) {
        return '⚠️ Maksimal 2000 karakter.';
    }

    const now = Date.now();

    for (const [key, value] of memories) {

        if (now - value.time > 1800000) {
            memories.delete(key);
        }
    }

    for (const [key, time] of cooldown) {

        if (now - time > 1800000) {
            cooldown.delete(key);
        }
    }

    requests = requests.filter(
        time => now - time < 86400000
    );

    if (now < blockedUntil) {
        return '⚠️ Gemini sedang mencapai batas kuota.';
    }

    if (
        processing.has(id) ||
        processing.size >= 2
    ) {
        return '⏳ AI sedang memproses pertanyaan.';
    }

    if (
        now - (cooldown.get(id) || 0) < 10000
    ) {
        return '⏳ Tunggu 10 detik sebelum bertanya lagi.';
    }

    const perMinute = requests.filter(
        time => now - time < 60000
    ).length;

    const perHour = requests.filter(
        time => now - time < 3600000
    ).length;

    if (
        perMinute >= 3 ||
        perHour >= 30 ||
        requests.length >= 100
    ) {
        return '⚠️ Batas penggunaan AI lokal tercapai.';
    }

    processing.add(id);

    cooldown.set(id, now);

    requests.push(now);

    try {

        const contents = [

            ...(memories.get(id)?.messages || []),

            {
                role: 'user',
                parts: [{ text }]
            }
        ];

        const endpoint =
            'https://generativelanguage.googleapis.com/' +
            'v1beta/models/' +
            encodeURIComponent(model) +
            ':generateContent';

        const response = await fetch(endpoint, {

            method: 'POST',

            headers: {
                'Content-Type': 'application/json',
                'x-goog-api-key': apiKey
            },

            signal: AbortSignal.timeout(45000),

            body: JSON.stringify({

                systemInstruction: {
                    parts: [
                        {
                            text: config.systemPrompt
                        }
                    ]
                },

                contents,

                generationConfig: {
                    temperature: 0.7,
                    maxOutputTokens: 2048
                }
            })
        });

        const data = await response.json();

        if (!response.ok) {

            console.error(
                'GEMINI ERROR:',
                response.status,
                data.error?.status
            );

            if (response.status === 429) {

                blockedUntil =
                    Date.now() + 60000;

                return '⚠️ Kuota Gemini tercapai.';
            }

            if (response.status === 404) {

                return '⚠️ Model Gemini tidak tersedia.';
            }

            if (
                response.status === 401 ||
                response.status === 403
            ) {

                return '⚠️ API Key atau akses bermasalah.';
            }

            return '⚠️ Gemini gagal memproses permintaan.';
        }

        const answer =
            data.candidates?.[0]
                ?.content?.parts
                ?.filter(part => !part.thought)
                ?.map(part => part.text || '')
                ?.join('')
                ?.trim();

        if (!answer) {

            return '⚠️ AI belum menghasilkan jawaban.';
        }

        contents.push({

            role: 'model',

            parts: [
                { text: answer }
            ]
        });

        memories.delete(id);

        memories.set(id, {
            messages: contents.slice(-12),
            time: Date.now()
        });

        if (memories.size > 100) {

            memories.delete(
                memories.keys().next().value
            );
        }

        return answer;

    } catch (error) {

        console.error(
            'AI ERROR:',
            error.name
        );

        return '⚠️ AI gagal terhubung. Coba kembali.';

    } finally {

        processing.delete(id);
    }
}

