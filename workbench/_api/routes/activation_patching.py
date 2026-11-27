from fastapi import APIRouter, Request, Depends
from fastapi.responses import StreamingResponse
from typing import List, Union
from pydantic import BaseModel


from ..state import AppState
from ..auth import require_user_email
from ..state import get_state
from ..sse import ToolEventStream
from ..tool_options import ToolOptions

from nnsightful.tools.activation_patching import activation_patching

router = APIRouter()

class ActivationPatchingRequest(BaseModel):
    """One activation-patching run.

    Attributes:
        options: The options patching takes on this model, by name
            (``ToolOptions``): a looped model's ``patch``. One left out runs
            at its default. Empty for a model whose patching takes none.
        src_tokens: The source prompt's token ids as the interface tokenized
            it, which ``src_pos`` index. When given with ``tgt_tokens``, the
            run patches exactly those tokens instead of tokenizing the
            prompts again; a prompt sent through a chat template comes this
            way, so that the positions picked on screen cannot shift.
        tgt_tokens: The target prompt's, which ``tgt_pos`` and ``tgt_freeze``
            index.
    """

    model_name: str
    src_prompt: str
    tgt_prompt: str
    src_pos: List[Union[int, List[int]]]
    tgt_pos: List[int]
    tgt_freeze: List[int] = []
    token_ids: List[int]
    options: dict[str, str] = {}
    src_tokens: List[int] | None = None
    tgt_tokens: List[int] | None = None


@router.post("/run")
async def run_activation_patching(
    request: ActivationPatchingRequest,
    state: AppState = Depends(get_state),
    user_email: str = Depends(require_user_email),
) -> StreamingResponse:
    model = state[request.model_name]
    options = ToolOptions.picked(activation_patching, model, request.options)
    tokenized = request.src_tokens is not None and request.tgt_tokens is not None

    return ToolEventStream(
        activation_patching,
        model,
        request.src_tokens if tokenized else request.src_prompt,
        request.tgt_tokens if tokenized else request.tgt_prompt,
        request.src_pos,
        request.tgt_pos,
        request.tgt_freeze,
        remote=state.remote,
        **options,
    ).response()
