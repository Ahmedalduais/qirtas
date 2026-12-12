# Security policy

## Supported versions

Qirtas is pre-1.0. Only the latest release receives fixes.

## Reporting a vulnerability

Please **do not** open a public issue for a security problem.

Use GitHub's private reporting: **Security → Advisories → Report a vulnerability**
on this repository. Include the version, your operating system, and the smallest
set of steps that reproduces the problem.

You can expect an acknowledgement within a few days. Once a fix is ready, the
advisory is published together with the release notes.

## Scope

Qirtas runs an agent that can read files, write files and execute commands in
the workspace you open, by design. Reports in scope include, for example:

- escaping the workspace sandbox or the approval prompt
- leaking API keys stored by the app
- remote code execution through a malicious MCP server, skill or attachment
- cross-site scripting in the rendered Markdown

Reports about the behaviour of a model you connected, or about a command you
approved yourself, are out of scope.
