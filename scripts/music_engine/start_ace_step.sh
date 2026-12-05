#!/usr/bin/env bash
set -euo pipefail

ENGINE_HOME="${CINESCORE_ACESTEP_HOME:-$HOME/.local/share/cinescore-music-engine/ACE-Step-1.5}"
MODEL_CACHE="${CINESCORE_MODEL_CACHE:-$HOME/.cache/cinescore-models}"
CHECKPOINTS="$MODEL_CACHE/acestep"

if [[ ! -x "$ENGINE_HOME/.venv/bin/uvicorn" ]]; then
  printf 'ACE-Step is not installed at %s. See docs/MUSIC_MODEL_ENGINE.md.\n' "$ENGINE_HOME" >&2
  exit 2
fi
mkdir -p "$CHECKPOINTS" "$MODEL_CACHE/huggingface"
if [[ ! -e "$ENGINE_HOME/checkpoints" ]]; then
  ln -s "$CHECKPOINTS" "$ENGINE_HOME/checkpoints"
elif [[ ! -L "$ENGINE_HOME/checkpoints" ]]; then
  printf 'Refusing to use an in-repo checkpoints directory. Move model files to %s and replace it with a symlink.\n' "$CHECKPOINTS" >&2
  exit 2
fi

export HF_HOME="$MODEL_CACHE/huggingface"
export ACESTEP_CHECKPOINTS_DIR="$CHECKPOINTS"
export ACESTEP_DEVICE="mps"
export ACESTEP_CONFIG_PATH="${ACESTEP_CONFIG_PATH:-acestep-v15-turbo}"
export ACESTEP_LM_MODEL_PATH="${ACESTEP_LM_MODEL_PATH:-acestep-5Hz-lm-0.6B}"
export ACESTEP_LM_BACKEND="mlx"
export ACESTEP_INIT_LLM="true"
export ACESTEP_NO_INIT="false"

cd "$ENGINE_HOME"
exec .venv/bin/acestep-api --host 127.0.0.1 --port "${ACESTEP_API_PORT:-8017}" --init-llm --lm-model-path "$ACESTEP_LM_MODEL_PATH"
