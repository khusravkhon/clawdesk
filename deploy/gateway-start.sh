#!/bin/sh
# Gateway container start: the ClawDesk bridge in the background, then OpenClaw as PID 1's child.
# One-off commands (`compose run --entrypoint …`) bypass this script.
case "$*" in
  *" gateway"*)
    # OpenClaw moves deleted agents here. Clear old contents before the Gateway uses it again.
    trash=/home/node/.Trash
    if [ -d "$trash" ] && [ ! -L "$trash" ]; then
      find -P "$trash" -xdev -mindepth 1 -depth -delete || echo "ClawDesk: could not empty the Gateway trash at $trash" >&2
    fi
    # OpenClaw 2026.8.35 looks for Claude Code's chat transcripts in ~/.claude/projects, and Claude Code writes them
    # to CLAUDE_CONFIG_DIR/projects. Not finding one, OpenClaw started a new Claude session on every turn and sent
    # the whole chat again ("reuse=invalidated:missing-transcript", 26.12.2026). One folder under both names.
    if [ -n "$CLAUDE_CONFIG_DIR" ] && [ ! -e /home/node/.claude/projects ]; then
      mkdir -p "$CLAUDE_CONFIG_DIR/projects" /home/node/.claude && ln -s "$CLAUDE_CONFIG_DIR/projects" /home/node/.claude/projects \
        || echo "ClawDesk: could not link Claude Code's transcripts; Claude turns will resend the whole chat" >&2
    fi
    node /usr/local/lib/clawdesk-plugin-repair.mjs || exit 1
    node /usr/local/lib/clawdesk-bridge.mjs &
    ;;
esac
exec "$@"
