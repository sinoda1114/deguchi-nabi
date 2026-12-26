# deguchi-nabi — Claude 用プロジェクト指示

このプロジェクトの**運用ルール正本は [`AGENTS.md`](./AGENTS.md)**。Claude Code も毎回 `AGENTS.md` に従うこと
（worktree フロー／PR は番人がマージ／GitHub が正本／Issue・Project タスク管理／供給網デフォルト）。
開発の進め方（計画・設計・TDD・検証・レビュー）は **pstack** に従う（下の「開発の進め方」）。

ここには Claude 固有の補足だけを置く。AGENTS.md と重複する内容は AGENTS.md を正とする（ドリフト防止）。

## Claude 固有メモ

- ツール呼び出しの `description`・ユーザー向け説明は **日本語**で書く。
- 重い処理・破壊的/外部影響のある操作は実行前に短く宣言し、確認を取る。
- 検証は Claude 自身が `tsc` / `eslint` / `test` で行い、PASS/FAIL を提示する（ユーザーをテスターにしない）。

## 開発の進め方は pstack に従う

計画・設計・TDD・検証・レビューなど、コードを書く開発の進め方は **pstack**（`pstack@cursor-plugins` プラグイン）に従う。

- コードを書く・直す・調べる開発タスクを受けたら、指示がなくても次を Read して従う。
  1. `<pstack>/docs/harness/claude-code.md`（Cursor の名前を Claude Code に読み替える表）
  2. `<pstack>/skills/poteto-mode/SKILL.md`（本体。タスクに合う playbook と principle の SKILL.md も読む）
- `<pstack>` は `~/.claude/plugins/installed_plugins.json` の `pstack@cursor-plugins` の `installPath`。
  クラウド（claude.ai/code）では claude-kit が同梱する `.claude/pstack/` を読む。
- pstack のスキルは Skill ツールから呼べない。`SKILL.md` を Read して従う。
- 言語・丁寧語・確認の規律・スキーマ変更の承認・ブランチ運用は、このファイル・AGENTS.md・`~/.claude/CLAUDE.md` が pstack より優先する。

## クラウドセッションで同梱の pstack を使うときの読み替え

クラウド（claude.ai/code）では pstack プラグインが登録されず、`.claude/pstack/` のファイルを Read するだけになる。
同梱ファイルは配布元と同一に保ち、違いはここで吸収する。

- **専用エージェント**: `pstack:poteto-agent` と `pstack:comment-sicko` は呼び出せない。`general-purpose` に委譲し、`.claude/pstack/agents/poteto-agent.md` または `.claude/pstack/agents/comment-sicko.md` を最初に Read して従うよう指示する。
- **スラッシュコマンド**: `/pstack:<name>` は使えない。`.claude/pstack/skills/<name>/SKILL.md` を Read して従う。
- **パス**: 手順内の `pstack/...`（`git show origin/main:pstack/...` を含む）は `.claude/pstack/...` と読み替える。計画ファイルへ転記するときも読み替えた後のパスを書く。
- **未同梱のスクリプト**: `poteto-mode/scripts/`（`watch-pr`・`check-plan.mjs`・`orch.ts` など）は無い。PR の状態は `gh pr view`・`gh pr checks` と未解決のレビュースレッドで判定する。GitHub CLI が無ければ GitHub の連携ツールを使う。計画の検査や worktree の監査は手で確認し、スクリプトを使っていないと明記する。
- **外部プラグインのスキル**: `control-ui`・`control-cli`・`deslop` は無い。UI の確認は、Playwright があればそれで行う。代替が無い工程は、飛ばしたことを明記する。
