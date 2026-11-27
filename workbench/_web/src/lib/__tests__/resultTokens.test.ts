import { describe, expect, it } from "bun:test";

import { resultTokens } from "../tokenize";

describe("resultTokens", () => {
    it("turns a lens result's input into prompt tokens", () => {
        expect(resultTokens(["The", " cat"])).toEqual([
            { idx: 0, id: -1, text: "The" },
            { idx: 1, id: -1, text: " cat" },
        ]);
    });

    it("marks the positions a chat template added", () => {
        const tokens = resultTokens(["<s>", "user", "Hi", "</s>"], [0, 1, 3]);
        expect(tokens.map((token) => token.template ?? false)).toEqual([true, true, false, true]);
    });

    it("marks none for a prompt sent as written", () => {
        expect(resultTokens(["Hi"], null).some((token) => token.template)).toBe(false);
    });
});
