"""The options nnsightful's tools declare for a model, on the workbench's side.

A tool's implementation for a kind of model can take options the tool takes
nowhere else: a looped model's logit lens takes a ``lens``, its activation
patching a ``patch``. nnsightful declares them (``Tool.options``), with the
labels and descriptions an interface shows. The workbench names none of
those: it sends each model's to the frontend with the model list, which draws
a control per option, and checks the ones a run's request picks.

The one option the workbench knows by name is how a prompt is sent, the chat
template (nnsightful's ``ChatTemplate``): whether a model can take it and
where a new chart starts with it are the catalog's to say.
"""

from typing import Any

from fastapi import HTTPException
from nnsightful import ChatTemplate, Tool, activation_patching, j_lens, logit_lens

from .metadata import ModelMetadata


class ToolOptions:
    """nnsightful's tool options, as the model list offers them and a run picks them.

    Attributes:
        TOOLS: The nnsightful tools, by the frontend's tool type.
        CHAT_FIRST: The tools whose new charts start on the chat template for
            a chat model. The lenses read a prompt the way the model was
            trained to; patching leaves it to the user, since the template's
            tokens move the positions a patch is picked at.
    """

    TOOLS: dict[str, Tool] = {
        "logit-lens": logit_lens,
        "jlens": j_lens,
        "activation-patching": activation_patching,
    }
    CHAT_FIRST = frozenset({"logit-lens", "jlens"})

    @classmethod
    def offered(
        cls, model_class: type, metadata: ModelMetadata
    ) -> dict[str, list[dict[str, Any]]]:
        """What each tool offers on a model: its class's options, narrowed by its catalog entry.

        The chat template is offered only to a model that ships one. Where a
        new chart should start on a value other than the option's default, the
        option carries it as ``initial``: the default stays what a run without
        the option does, which is what a chart saved before the option
        existed ran with.

        Returns:
            Each tool's options (nnsightful's ``ToolOption``, as dicts, with
            ``initial`` where it applies) by the frontend's tool type. A tool
            that takes none is left out.
        """
        offered = {}
        for tool_type, tool in cls.TOOLS.items():
            options = []
            for option in tool.options(model_class):
                if option is not ChatTemplate.OPTION:
                    options.append(option.model_dump())
                elif metadata.chat_template:
                    chat_first = metadata.is_chat and tool_type in cls.CHAT_FIRST
                    initial = {"initial": ChatTemplate.CHAT} if chat_first else {}
                    options.append({**option.model_dump(), **initial})
            if options:
                offered[tool_type] = options
        return offered

    @staticmethod
    def picked(tool: Tool, model: Any, picked: dict[str, str]) -> dict[str, str]:
        """A request's options, checked against those ``tool`` takes on ``model``.

        Raises:
            HTTPException: 422 for a name the tool has no option of on this
                model, or a value its option does not take.
        """
        declared = {option.name: option for option in tool.options(model)}
        unknown = sorted(picked.keys() - declared.keys())
        if unknown:
            raise HTTPException(
                status_code=422,
                detail=f"This tool takes no option {unknown[0]!r} on this model.",
            )
        try:
            return {name: declared[name].check(value) for name, value in picked.items()}
        except ValueError as error:
            raise HTTPException(status_code=422, detail=str(error)) from error
