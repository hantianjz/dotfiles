# Diary

- `/rex-read` saves reviewed snapshots as session files and inserts only their references in the composer.
- `/rex-read` prompts for a copied block ID without treating it as a secret.
- Ignore lock files created beside both symlinked Omp profile configs. Keep the configs tracked.
- Rex Watch shows explicit file targets and short hints for recognized file errors without exposing raw tool payloads.
- Remove `/rex-watch`. Use Agent Hub to monitor Omp subagents.
- AeroSpace targets the focused local Rex app for pane moves, even when other Rex clients are connected.
- Double Ctrl+A in Rex sends one Ctrl+A to the shell for line navigation, matching tmux.
- Envy installs sesh on macOS. Rex uses Cmd+K for the local sesh picker and Cmd+L for the last session.
- Remove Rex's Ctrl+A then r AI session renaming shortcut. Manual renaming stays available.
- Use a narrow Sesh picker with default terminal text, running sessions, and the top ten zoxide folders. Agent badges show status in color and jump to the highest-priority agent pane.
- Both profiles use Smart Brevity for replies, drafts and reviews. Caveman is off by default on this machine and available for private chat. Ponytail stays at Full.
- Explore lets Omp track todos, write workspace Markdown notes, and request approval for scratch Bash probes. Code and config writes stay outside Explore.
- Explore and `/draft-plan` use Omp's `@plan` role. Approved drafts switch to `@default` before implementation. Native `/plan` exits Explore.
- Envy installs `omp-rex` for Rex pane tools and diagnostics without rewriting Rex configuration.
- Envy installs a regular Rex loader for `/rex doctor` while keeping keybindings and Omp's narrow resume rule linked to dotfiles.
- Rex accepts Omp resume reports from both the installed launcher and its resolved executable, with the same session path and argument restrictions.
