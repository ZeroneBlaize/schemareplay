# Security Policy

## Supported Versions

`schemareplay` is actively maintained on the `main` branch.

## Reporting a Vulnerability

Please report security issues privately rather than opening a public issue:

- **Contact:** `zeroneblaize+github@gmail.com`

## Privacy & Client-Side Execution Model

- All CSV parsing, schema-drift diffing, fuzzy header remapping, cleaning replay, and Python/DuckDB code generation execute **100% locally in your browser**.
- Zero CSV bytes, headers, or recipe files are ever transmitted to any server.
- Generated Python (`pandas`) and DuckDB SQL scripts escape all column identifiers and string literals safely to prevent code or SQL injection from malicious CSV headers.
