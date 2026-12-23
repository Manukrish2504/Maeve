#!/bin/sh
# transcribe.sh <audio file> — prints what a WhatsApp voice note says (Opus → 16 kHz WAV with ffmpeg → whisper.cpp, on this Mac).
# Exit 3 when ffmpeg, whisper-cli or the model is missing (scripts/install.sh fetches the model).
model="${WHISPER_MODEL:-${MAEVE_HOME:-$HOME/Maeve}/models/ggml-large-v3-turbo-q5_0.bin}"
[ -f "$model" ] && command -v ffmpeg >/dev/null && command -v whisper-cli >/dev/null || exit 3
wav="${TMPDIR:-/tmp}/maeve-voice-$$.wav"
trap 'rm -f "$wav"' EXIT
# local files only, and a voice note (.ogg/.opus) is read as Ogg whatever it claims to be, so a crafted file cannot act as a playlist that fetches URLs
case "$1" in *.ogg|*.opus|*.oga) fmt="-f ogg" ;; *) fmt="" ;; esac
ffmpeg -loglevel error -nostdin -y -protocol_whitelist file $fmt -i "$1" -ar 16000 -ac 1 "$wav" || exit 1
# the prompt only teaches it how the agent's name is spelled; whisper prints [BLANK_AUDIO] for silence
whisper-cli -m "$model" -f "$wav" -l auto -nt -np --prompt "Maeve" 2>/dev/null | sed 's/\[BLANK_AUDIO\]//g' | tr -s ' \n' ' ' | sed 's/^ //; s/ $//'
