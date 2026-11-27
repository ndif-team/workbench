"use client";

import { useState, useEffect, useCallback, useRef, useMemo } from "react";
import { useParams } from "next/navigation";
import { useScopedWorkspaceId } from "@/components/providers/WorkspaceScopeProvider";
import { ToolRunButton } from "@/app/(shell)/components/ToolRunButton";
import { toolMeta } from "@/app/(shell)/components/toolMeta";
import { TriangleAlert } from "lucide-react";
import { useJLens } from "@/lib/api/jlensApi";
import { useUpdateChartConfig } from "@/lib/api/configApi";
import { JLensConfigData, JLensData } from "@/types/jlens";
import { encodeText, resultTokens } from "@/lib/tokenize";
import { Token, ToolOption } from "@/types/models";
import { jlensConfigEqualsExceptModel, tokenTextSequencesEqual } from "@/lib/configModelDiff";
import { useDraftModel } from "@/hooks/useDraftModel";
import { useToolOptions } from "@/hooks/useToolOptions";
import { ToolOptions } from "@/lib/toolOptions";
import { useFocusNewChartPrompt } from "@/hooks/useFocusNewChartPrompt";
import { useBlurTokenizeScheduler } from "@/hooks/useBlurTokenizeScheduler";
import { useBackgroundTokenPair } from "@/hooks/useBackgroundTokenPair";
import { ToolPanelHeader } from "@/app/(shell)/components/ToolPanelHeader";
import { LensPromptEditor } from "@/app/(shell)/components/lens/LensPromptEditor";
import { LensParams } from "@/app/(shell)/components/lens/LensParams";
import { ToolOptionControls, ToolOptionNotes } from "@/app/(shell)/components/ToolOptionControls";
import { FloatingToolComposer } from "@/app/(shell)/components/FloatingToolComposer";
import { useCapture } from "@/lib/analytics";

interface JLensConfig {
    id: string;
    data: JLensConfigData;
    type: string;
}

interface JLensControlsProps {
    initialConfig: JLensConfig;
    selectedModel: string;
    /** The options the lens takes on the selected model (`ToolOptions.of`),
     * picked here and sent with a run. */
    options: ToolOption[];
    modelsAvailable: boolean;
    /** True while the models query is in flight. Used to suppress the
     * "unavailable" banner during a fetch — even if the previous state was
     * an error. */
    modelsLoading?: boolean;
    hasExistingData?: boolean;
    /** "panel" is the side panel; "floating" is the phone's composer over the
     * chart (`FloatingToolComposer`). */
    layout?: "panel" | "floating";
    /** Whether the selected model supports j-lens (has a Jacobian lens). When
     * false the controls are greyed out and a banner invites picking another
     * model. Defaults to true. */
    modelSupported?: boolean;
}

export function JLensControls({
    initialConfig,
    selectedModel,
    options,
    modelsAvailable,
    modelsLoading = false,
    hasExistingData = false,
    layout = "panel",
    modelSupported = true,
}: JLensControlsProps) {
    const { chartId } = useParams<{ chartId: string }>();
    const workspaceId = useScopedWorkspaceId();
    const capture = useCapture();

    const openedRef = useRef(false);
    useEffect(() => {
        if (openedRef.current) return;
        openedRef.current = true;
        capture("tool_opened", { tool: "jlens" });
    }, [capture]);

    const savedPrompt = initialConfig.data?.prompt || "";
    const savedTopk = initialConfig.data?.topk ?? 5;
    const savedIncludeEntropy = initialConfig.data?.includeEntropy ?? false;
    const savedModel = initialConfig.data?.model ?? "";

    const [prompt, setPrompt] = useState(savedPrompt);
    const [topk, setTopk] = useState(savedTopk);
    const [includeEntropy, setIncludeEntropy] = useState(savedIncludeEntropy);
    const toolOptions = useToolOptions(
        options,
        initialConfig.data?.options,
        !hasExistingData || selectedModel !== savedModel,
    );
    const { reset: resetOptions } = toolOptions;
    // How the prompt is tokenized on screen: under the picks, and under the
    // saved config's for the saved prompt.
    const template = ToolOptions.template(toolOptions.values);
    const savedTemplate = ToolOptions.template(toolOptions.savedValues);
    const { draftModel, setDraftModel, restoreWorkspaceModel } = useDraftModel(
        savedModel,
        initialConfig.id,
    );

    const shouldAutoRunRef = useRef(savedPrompt.trim().length > 0 && !hasExistingData);
    const hasAutoRunRef = useRef(false);

    const [tokenData, setTokenData] = useState<Token[]>([]);
    const [editingText, setEditingText] = useState(true);
    const [tokenizedModel, setTokenizedModel] = useState<string | null>(null);

    // Tokens of the saved prompt under (saved model, selected model). Both run
    // in the background and are used only by the tokenization-differs banner.
    // They never replace the visible `tokenData` — that change is gated by the
    // banner's explicit "Update config to selected model" action.
    const {
        underSaved: savedPromptTokensUnderSavedModel,
        underSelected: savedPromptTokensUnderSelectedModel,
    } = useBackgroundTokenPair(savedPrompt, savedModel, selectedModel);

    const lastSyncedPromptRef = useRef<string>(savedPrompt);
    // The prompt that produced the current `tokenData`. Used by handleTokenize
    // to detect a real prompt edit (vs. a passive blur that just re-tokenizes
    // under a swapped model).
    const lastTokenizedPromptRef = useRef<string>("");

    /** Shows a finished run's own tokens, so a run never waits on the tokenizer. */
    const showRunTokens = useCallback(
        (data: Pick<JLensData, "input" | "template">, model: string, ranPrompt: string) => {
            setTokenData(resultTokens(data.input, data.template));
            setTokenizedModel(model);
            setEditingText(false);
            lastTokenizedPromptRef.current = ranPrompt;
        },
        [],
    );

    const textareaRef = useRef<HTMLTextAreaElement>(null);
    const tokenContainerRef = useRef<HTMLDivElement>(null);

    const { mutateAsync: computeJLens, isPending: isComputing } = useJLens();
    const { mutateAsync: updateConfig, isPending: isUpdatingConfig } = useUpdateChartConfig();

    const isExecuting = isComputing || isUpdatingConfig;
    // An unsupported model (no Jacobian lens) makes the controls read-only, the
    // same way an unavailable/cold model does — the run can't succeed.
    const interactive = modelsAvailable && !isExecuting && modelSupported;
    useFocusNewChartPrompt(chartId, textareaRef, editingText && interactive && !prompt);

    useEffect(() => {
        const configPrompt = initialConfig.data?.prompt || "";
        if (configPrompt && configPrompt !== lastSyncedPromptRef.current) {
            setPrompt(configPrompt);
            lastSyncedPromptRef.current = configPrompt;
        }
    }, [initialConfig.data?.prompt]);

    // Auto-retokenize on selected-model change when the chart has no data
    // yet. During initial composition the user has no committed visualization
    // to protect, so swapping the global model selector should immediately
    // re-tokenize under the new model and align draftModel — the explicit
    // Sync action is hidden by its !hasExistingData guard.
    useEffect(() => {
        if (hasExistingData) return;
        if (editingText) return; // user is mid-typing; blur will handle it
        if (!prompt || !selectedModel) return;
        if (tokenizedModel === selectedModel) return;
        let cancelled = false;
        encodeText(prompt, selectedModel, true, template)
            .then((tokens) => {
                if (cancelled || tokens.length === 0) return;
                setTokenData(tokens);
                setTokenizedModel(selectedModel);
                lastTokenizedPromptRef.current = prompt;
                setDraftModel(selectedModel);
            })
            .catch(() => {
                /* tokenizer failure — leave editor open */
            });
        return () => {
            cancelled = true;
        };
    }, [selectedModel, hasExistingData, editingText, prompt, tokenizedModel, template]);

    // Initial-load tokenization for the visible token view. Uses the SAVED
    // model — the one that produced the existing visualization — so switching
    // the global model selector doesn't silently re-tokenize what the user is
    // looking at. Only re-fires when the chart itself changes.
    useEffect(() => {
        const fetchTokens = async () => {
            if (!savedPrompt || !savedModel) return;
            try {
                const tokens = await encodeText(savedPrompt, savedModel, true, savedTemplate);
                if (tokens.length > 0) {
                    setTokenData(tokens);
                    setTokenizedModel(savedModel);
                    setEditingText(false);
                    lastTokenizedPromptRef.current = savedPrompt;
                }
            } catch {
                /* tokenizer load failure surfaces elsewhere; keep editor open */
            }
        };
        fetchTokens();
    }, [initialConfig.id, savedPrompt, savedModel, savedTemplate]);

    useEffect(() => {
        let isCancelled = false;
        const autoRunJLens = async () => {
            if (
                !shouldAutoRunRef.current ||
                hasAutoRunRef.current ||
                !selectedModel ||
                !modelsAvailable
            ) {
                return;
            }
            hasAutoRunRef.current = true;
            shouldAutoRunRef.current = false;
            try {
                // Same trim as handleSubmit — the auto-run path (landing page /
                // auto-run on open) is a second submit path and must not send a
                // trailing-space prompt either.
                const trimmedPrompt = savedPrompt.trim();
                setPrompt(trimmedPrompt);
                const config: JLensConfigData = {
                    model: selectedModel,
                    prompt: trimmedPrompt,
                    topk: savedTopk,
                    includeEntropy: savedIncludeEntropy,
                    options: toolOptions.values,
                };
                const data = await computeJLens({
                    lensRequest: { completion: config, chartId },
                    configId: initialConfig.id,
                    trigger: "launch",
                });
                if (isCancelled) return;
                showRunTokens(data, selectedModel, trimmedPrompt);
                await updateConfig({
                    configId: initialConfig.id,
                    chartId,
                    config: { data: config, workspaceId, type: "jlens" },
                });
                if (isCancelled) return;
                lastSyncedPromptRef.current = trimmedPrompt;
            } catch {
                /* one-shot auto-run; the mutations toast and report their failures */
            }
        };
        const timer = setTimeout(autoRunJLens, 800);
        return () => {
            isCancelled = true;
            clearTimeout(timer);
        };
    }, [
        selectedModel,
        modelsAvailable,
        savedPrompt,
        savedTopk,
        savedIncludeEntropy,
        toolOptions.values,
        chartId,
        initialConfig.id,
        workspaceId,
        computeJLens,
        updateConfig,
        showRunTokens,
    ]);

    const autoResizeTextarea = useCallback(() => {
        if (textareaRef.current) {
            textareaRef.current.style.height = "auto";
            textareaRef.current.style.height = `${textareaRef.current.scrollHeight}px`;
        }
    }, []);

    useEffect(() => {
        if (editingText) autoResizeTextarea();
    }, [prompt, editingText, autoResizeTextarea]);

    const escapeTokenArea = useCallback(() => {
        setEditingText(true);
        setTimeout(() => {
            if (textareaRef.current) {
                textareaRef.current.focus();
                const length = textareaRef.current.value.length;
                textareaRef.current.setSelectionRange(length, length);
            }
        }, 0);
    }, []);

    /** Counts runs, so a preview that started before one can tell it is stale. */
    const runCountRef = useRef(0);
    const blurTokenize = useBlurTokenizeScheduler();

    /** The preview after the prompt loses focus. A run does not depend on it,
     * so its failure is silent, and one that a run overtakes is dropped. */
    const handleTokenize = useCallback(async () => {
        if (!prompt.trim()) return;
        const runsBefore = runCountRef.current;
        let tokens: Token[];
        try {
            tokens = await encodeText(prompt, selectedModel, true, template);
        } catch {
            return;
        }
        if (tokens.length === 0 || runCountRef.current !== runsBefore) return;
        const promptChanged = prompt !== lastTokenizedPromptRef.current;
        const modelChanged = tokenizedModel !== null && tokenizedModel !== selectedModel;
        setTokenData(tokens);
        setTokenizedModel(selectedModel);
        setEditingText(false);
        lastTokenizedPromptRef.current = prompt;
        // Editing the prompt under a different selected model implicitly
        // commits the draft to that model — same effect as the explicit
        // "Update config to selected model" action. topk/includeEntropy are
        // intentionally NOT touched here; only the Reset button resets them.
        if (promptChanged && modelChanged) {
            setDraftModel(selectedModel);
        }
    }, [prompt, selectedModel, tokenizedModel, template]);

    // The preview follows the chat template being switched on or off, since
    // the template's tokens are part of what the prompt becomes.
    const previewedTemplateRef = useRef(template);
    useEffect(() => {
        if (previewedTemplateRef.current === template) return;
        previewedTemplateRef.current = template;
        if (!editingText && prompt.trim()) void handleTokenize();
    }, [template, editingText, prompt, handleTokenize]);

    const handleSubmit = useCallback(async () => {
        // Trim surrounding whitespace: a trailing space tokenizes as its own
        // token and collapses the model's prediction onto whitespace/digits.
        const trimmedPrompt = prompt.trim();
        if (!trimmedPrompt) return;
        blurTokenize.cancel();
        runCountRef.current += 1;

        const config: JLensConfigData = {
            model: selectedModel,
            prompt: trimmedPrompt,
            topk,
            includeEntropy,
            options: toolOptions.values,
        };

        try {
            const data = await computeJLens({
                lensRequest: { completion: config, chartId },
                configId: initialConfig.id,
                trigger: "run",
            });
            showRunTokens(data, selectedModel, trimmedPrompt);
            await updateConfig({
                configId: initialConfig.id,
                chartId,
                config: { data: config, workspaceId, type: "jlens" },
            });
        } catch {
            // The mutations toast; a failed run must not save its config.
            return;
        }
        // Land draftModel on the model that just persisted so the banner
        // doesn't flash between the run completing and the refetch arriving.
        setDraftModel(selectedModel);
        lastSyncedPromptRef.current = trimmedPrompt;
    }, [
        prompt,
        topk,
        includeEntropy,
        toolOptions.values,
        selectedModel,
        chartId,
        initialConfig.id,
        workspaceId,
        computeJLens,
        updateConfig,
        showRunTokens,
        blurTokenize,
    ]);

    const handlePromptChange = useCallback((e: React.ChangeEvent<HTMLTextAreaElement>) => {
        setPrompt(e.target.value);
    }, []);

    const handleKeyDown = useCallback(
        (e: React.KeyboardEvent) => {
            if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                e.preventDefault();
                handleSubmit();
            }
        },
        [handleSubmit],
    );

    const handleTextareaBlur = useCallback(() => {
        blurTokenize.schedule(() => {
            const activeElement = document.activeElement;
            const withinTextarea = activeElement && textareaRef.current?.contains(activeElement);
            const withinToken = activeElement && tokenContainerRef.current?.contains(activeElement);
            const popoverOpen = document.querySelector("[data-radix-popper-content-wrapper]");
            if (withinTextarea || withinToken || popoverOpen) return;
            if (prompt.trim()) handleTokenize();
        });
    }, [prompt, handleTokenize, blurTokenize]);

    const resetDraft = useCallback(() => {
        blurTokenize.cancel();
        setPrompt(savedPrompt);
        setTopk(savedTopk);
        setIncludeEntropy(savedIncludeEntropy);
        resetOptions();
        setDraftModel(savedModel);
        restoreWorkspaceModel(savedModel);
        lastSyncedPromptRef.current = savedPrompt;

        // Re-tokenize the restored prompt under the saved model so the
        // visible token view matches the restored config.
        if (!savedPrompt || !savedModel) return;
        encodeText(savedPrompt, savedModel, true, savedTemplate)
            .then((tokens) => {
                if (tokens.length > 0) {
                    setTokenData(tokens);
                    setTokenizedModel(savedModel);
                    setEditingText(false);
                    lastTokenizedPromptRef.current = savedPrompt;
                }
            })
            .catch(() => {
                /* user can manually retokenize */
            });
    }, [
        savedPrompt,
        savedTopk,
        savedIncludeEntropy,
        savedModel,
        savedTemplate,
        resetOptions,
        blurTokenize,
        setDraftModel,
        restoreWorkspaceModel,
    ]);

    // Acknowledge "use the selected model for this chart". Local-only — the
    // DB row is unchanged until the user clicks Run. Also re-tokenizes the
    // visible prompt under the new model so the user can see the difference.
    const updateConfigModel = useCallback(() => {
        if (!selectedModel) return;
        blurTokenize.cancel();
        setDraftModel(selectedModel);
        if (!prompt) return;
        encodeText(prompt, selectedModel, true, template)
            .then((tokens) => {
                if (tokens.length > 0) {
                    setTokenData(tokens);
                    setTokenizedModel(selectedModel);
                    setEditingText(false);
                    lastTokenizedPromptRef.current = prompt;
                }
            })
            .catch(() => {
                /* user can manually retokenize */
            });
    }, [selectedModel, prompt, template, blurTokenize, setDraftModel]);

    // --- diff state -----------------------------------------------------------

    const draftMatchesSaved = useMemo(
        () =>
            jlensConfigEqualsExceptModel(initialConfig.data, {
                prompt,
                topk,
                includeEntropy,
            }) && toolOptions.matchesSaved,
        [initialConfig.data, prompt, topk, includeEntropy, toolOptions.matchesSaved],
    );

    // Draft is dirty if any non-model field differs OR the draft model differs
    // from the saved model. Either way, the Unsaved-changes banner fires.
    const draftDirty = !draftMatchesSaved || draftModel !== savedModel;

    // The "use selected model?" banner is about the gap between the user's
    // current intent for this chart (draftModel) and the workspace selection.
    const modelMismatchVsConfig = modelsAvailable && !!draftModel && draftModel !== selectedModel;

    const tokenizationDiffers = useMemo(() => {
        if (!modelMismatchVsConfig) return false;
        if (!savedPromptTokensUnderSavedModel || !savedPromptTokensUnderSelectedModel) {
            return false;
        }
        return !tokenTextSequencesEqual(
            savedPromptTokensUnderSavedModel,
            savedPromptTokensUnderSelectedModel,
        );
    }, [
        modelMismatchVsConfig,
        savedPromptTokensUnderSavedModel,
        savedPromptTokensUnderSelectedModel,
    ]);

    // Title-row action visibility (see handoff §3).
    const showReset = draftDirty && hasExistingData;
    const showSync = modelMismatchVsConfig;
    const viewMode = !modelsAvailable && !modelsLoading;

    const floating = layout === "floating";

    const promptEditor = (
        <LensPromptEditor
            layout={layout}
            editing={editingText}
            prompt={prompt}
            tokens={tokenData}
            loading={isExecuting}
            interactive={interactive}
            textareaRef={textareaRef}
            tokenContainerRef={tokenContainerRef}
            onChange={(e) => {
                handlePromptChange(e);
                autoResizeTextarea();
            }}
            onKeyDown={handleKeyDown}
            onBlur={handleTextareaBlur}
            onEdit={escapeTokenArea}
        />
    );

    /** The run's parameters; the options the model's lens takes join the
     * entropy check. The side panel explains them in tooltips, the phone's
     * popover (`touch`) under the parameters. */
    const params = (touch: boolean) => (
        <>
            <LensParams
                topk={topk}
                onTopkChange={setTopk}
                includeEntropy={includeEntropy}
                onIncludeEntropyChange={setIncludeEntropy}
                disabled={!interactive}
            >
                <ToolOptionControls
                    options={toolOptions.options}
                    values={toolOptions.values}
                    onPick={toolOptions.pick}
                    disabled={!interactive}
                    touch={touch}
                />
            </LensParams>
            {touch && <ToolOptionNotes options={toolOptions.options} values={toolOptions.values} />}
        </>
    );

    const unsupportedNotice = !modelSupported && (
        <div
            role="status"
            className="flex items-start gap-2 rounded border border-amber-300/70 bg-amber-50 px-3 py-2 text-sm text-amber-800 dark:border-amber-700/40 dark:bg-amber-950/30 dark:text-amber-200"
        >
            <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
            <span>
                {selectedModel ? (
                    <>
                        <span className="font-medium">{selectedModel}</span> has no J-Lens (Jacobian
                        lens).
                    </>
                ) : (
                    "This model has no J-Lens (Jacobian lens)."
                )}{" "}
                Pick a model with a lens from the header to run J-Lens.
            </span>
        </div>
    );

    const actions = {
        viewMode,
        showReset,
        showSync,
        isExecuting,
        onReset: resetDraft,
        onSync: updateConfigModel,
    };

    if (floating) {
        return (
            <FloatingToolComposer
                title="J-Lens"
                prompt={promptEditor}
                params={params(true)}
                notice={unsupportedNotice}
                runDisabled={!interactive || !prompt.trim()}
                onRun={handleSubmit}
                actions={actions}
            />
        );
    }

    return (
        <>
            <ToolPanelHeader title="J-Lens" reference={toolMeta("jlens")?.reference} {...actions} />
            <div className="p-3 flex-1 overflow-auto flex flex-col gap-4">
                {unsupportedNotice}
                {promptEditor}

                {params(false)}

                <ToolRunButton
                    tool="jlens"
                    busy={isExecuting}
                    onClick={handleSubmit}
                    disabled={!interactive || !prompt.trim()}
                />

                <ToolRunButton.Shortcut />
            </div>
        </>
    );
}
