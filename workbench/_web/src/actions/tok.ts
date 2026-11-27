"use server";

import type { Token } from "@/types/models";
import { PreTrainedTokenizer } from "@huggingface/transformers";
import { TokenizerLoadError } from "@/actions/errors";

// Module-level cache for tokenizers by model name
const tokenizerCache = new Map<string, PreTrainedTokenizer>();

async function getTokenizer(modelName: string): Promise<PreTrainedTokenizer> {
    const cached = tokenizerCache.get(modelName);
    if (cached) return cached;

    const tokenizer = await PreTrainedTokenizer.from_pretrained(modelName);
    tokenizerCache.set(modelName, tokenizer);
    return tokenizer;
}

/**
 * A prompt as a model's chat template lays it out: the first message of a
 * conversation, up to where the text of the model's reply begins. This
 * renders the same tokens nnsightful's `ChatTemplate` runs a
 * `template: "chat"` prompt on, so that the positions picked on screen are
 * the ones a run patches.
 */
class ChatPrompt {
    /** The stand-in reply `render` cuts the conversation at (nnsightful's
     * `ChatTemplate.REPLY`). */
    private static readonly REPLY = "ZQXREPLYZQX";

    /** The templates repos keep in a file of their own, by model. transformers.js
     * reads only the one inside `tokenizer_config.json`. */
    private static readonly files = new Map<string, Promise<string | undefined>>();

    /** The model's standalone `chat_template.jinja`, or undefined when its
     * template is the tokenizer config's own (or it has none). */
    private static file(model: string): Promise<string | undefined> {
        let template = ChatPrompt.files.get(model);
        if (!template) {
            const token = process.env.HF_TOKEN;
            template = fetch(`https://huggingface.co/${model}/resolve/main/chat_template.jinja`, {
                headers: token ? { Authorization: `Bearer ${token}` } : undefined,
            }).then(
                (response) => (response.ok ? response.text() : undefined),
                () => undefined,
            );
            ChatPrompt.files.set(model, template);
        }
        return template;
    }

    /**
     * `prompt` as a user's message, up to where the reply's text begins: the
     * conversation rendered with a stand-in reply and cut where that reply
     * starts, which keeps whatever the template writes in front of a reply's
     * text (its generation prompt, and on some models a turn or channel
     * marker or an empty thinking block). Falls back to the generation
     * prompt for a template that cannot render a reply, or that renders the
     * conversation before it differently.
     */
    private static render(
        tokenizer: PreTrainedTokenizer,
        prompt: string,
        template: string | undefined,
    ): string {
        const options = { tokenize: false, ...(template ? { chat_template: template } : {}) };
        const user = { role: "user", content: prompt };
        const prompted = tokenizer.apply_chat_template([user], {
            ...options,
            add_generation_prompt: true,
        }) as string;
        let replied: string;
        try {
            replied = tokenizer.apply_chat_template(
                [user, { role: "assistant", content: ChatPrompt.REPLY }],
                options,
            ) as string;
        } catch {
            return prompted;
        }
        const cut = replied.lastIndexOf(ChatPrompt.REPLY);
        return cut < 0 || !replied.startsWith(prompted) ? prompted : replied.slice(0, cut);
    }

    /**
     * The token ids of `prompt` as a user's message, and how many of them at
     * each end are the template's own. The template is applied once, to ids:
     * its text already holds the special tokens. The prompt is found in the
     * rendered text (as written, or trimmed as some templates trim a
     * message), and what comes before and after it is matched against the two
     * ends of the ids.
     */
    static async encode(
        tokenizer: PreTrainedTokenizer,
        model: string,
        prompt: string,
    ): Promise<{ ids: number[]; head: number; tail: number }> {
        const template = tokenizer.chat_template ? undefined : await ChatPrompt.file(model);
        const text = ChatPrompt.render(tokenizer, prompt, template);
        const encode = (part: string) =>
            Array.from(tokenizer.encode(part, { add_special_tokens: false })) as number[];
        const ids = encode(text);

        const content = [prompt, prompt.trim()].find((c) => c && text.includes(c));
        if (!content) return { ids, head: 0, tail: 0 };
        const start = text.lastIndexOf(content);
        const before = encode(text.slice(0, start));
        const after = encode(text.slice(start + content.length));

        let head = 0;
        while (head < Math.min(before.length, ids.length) && ids[head] === before[head]) head++;
        let tail = 0;
        while (
            tail < Math.min(after.length, ids.length - head) &&
            ids[ids.length - 1 - tail] === after[after.length - 1 - tail]
        ) {
            tail++;
        }
        return { ids, head, tail };
    }
}

/**
 * Tokenizes `text` under `model`. With `template: "chat"` the text is sent
 * through the model's chat template first (`ChatPrompt`), and the tokens the
 * template added are marked `template`.
 */
export async function encodeText(
    text: string,
    model: string,
    addSpecialTokens: boolean = true,
    template?: string,
): Promise<Token[]> {
    if (!model) throw new Error("No model specified");
    if (!text || !text.trim()) return [];

    let tokenizer: PreTrainedTokenizer;
    try {
        tokenizer = await getTokenizer(model);
    } catch (error) {
        throw new TokenizerLoadError(model, error);
    }

    if (template === "chat") {
        const { ids, head, tail } = await ChatPrompt.encode(tokenizer, model, text);
        return ids.map((id, index) => ({
            id,
            text: tokenizer.decode([id]),
            idx: index,
            ...(index < head || index >= ids.length - tail ? { template: true } : {}),
        }));
    }

    const tokenIds = await Promise.resolve(
        tokenizer.encode(text, { add_special_tokens: addSpecialTokens }) as unknown as
            | Promise<number[]>
            | number[],
    );
    const ids = Array.isArray(tokenIds) ? tokenIds : await tokenIds;

    const tokens: Token[] = ids.map((id, index) => ({
        id,
        text: tokenizer.decode([id]),
        idx: index,
    }));

    return tokens;
}
