import { describe, expect, it } from "bun:test";

import { savedChartView } from "../configModelDiff";

const VIEW = { viewStart: 0, viewSize: 12 };

const config = (model: string, uiState?: typeof VIEW) => ({ data: { model, uiState } });
const chart = (model?: string) => ({ data: { meta: { model } } });

describe("savedChartView", () => {
    it("restores the view saved on the model the chart's data ran on", () => {
        expect(savedChartView(config("org/small", VIEW), chart("org/small"))).toBe(VIEW);
    });

    it("restores nothing while the config still names the previous model", () => {
        expect(savedChartView(config("org/small", VIEW), chart("org/large"))).toBeUndefined();
    });

    it("restores the view when either side names no model", () => {
        expect(savedChartView(config("org/small", VIEW), chart())).toBe(VIEW);
        expect(savedChartView(config("org/small", VIEW), null)).toBe(VIEW);
        expect(savedChartView(config("", VIEW), chart("org/large"))).toBe(VIEW);
    });

    it("has no view for a chart that saved none", () => {
        expect(savedChartView(config("org/small"), chart("org/small"))).toBeUndefined();
        expect(savedChartView(undefined, chart("org/small"))).toBeUndefined();
    });
});
