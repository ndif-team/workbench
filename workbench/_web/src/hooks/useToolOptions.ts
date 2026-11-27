import { useCallback, useMemo, useState } from "react";
import { ToolOptions } from "@/lib/toolOptions";
import type { ToolOption, ToolOptionValues } from "@/types/models";

/**
 * A tool's Controls' state for the options its model offers (`ToolOptions.of`).
 *
 * The picks made here sit on top of the chart's saved ones and are kept while
 * another model is selected, but only what the selected model offers reaches a
 * config or a run: `values` is `undefined` for a model that offers nothing.
 *
 * An option neither picked nor saved is at its default on a chart that has
 * run, since that is what the run did, and at where the model starts it
 * (`ToolOption.initial`) on a `fresh` one.
 *
 * @param options The options the tool takes on the selected model.
 * @param saved The picks in the chart's saved config.
 * @param fresh Whether the chart has not run on the selected model yet.
 */
export function useToolOptions(
    options: ToolOption[],
    saved: ToolOptionValues | undefined,
    fresh = false,
) {
    const [picked, setPicked] = useState<ToolOptionValues>({});

    const savedValues = useMemo(
        () => ToolOptions.values(options, saved, fresh),
        [options, saved, fresh],
    );
    const values = useMemo(
        () => ToolOptions.values(options, { ...saved, ...picked }, fresh),
        [options, saved, picked, fresh],
    );
    const matchesSaved = useMemo(
        () => ToolOptions.equal(values, savedValues),
        [values, savedValues],
    );

    const pick = useCallback(
        (name: string, value: string) => setPicked((before) => ({ ...before, [name]: value })),
        [],
    );
    const reset = useCallback(() => setPicked({}), []);

    return {
        /** The options offered. */
        options,
        /** What a run sends and a config saves. */
        values,
        /** What the chart's saved config runs with, before any pick made here. */
        savedValues,
        /** Whether the saved config would run with the same values. */
        matchesSaved,
        pick,
        /** Goes back to the saved picks. */
        reset,
    };
}
