# Security Policy

## Supported Versions

Security fixes are maintained for the active repository branches:

| Branch | Supported |
| :--- | :--- |
| `main` | Yes |
| `dev` | Best effort (pre-release) |

## Reporting a Vulnerability

If you discover a security vulnerability in **OSL Auctioneer**, please **do not** open a public GitHub issue or disclose the issue publicly before it has been reviewed and patched.

Report suspected vulnerabilities privately using one of the following options:

- **GitHub Private Vulnerability Reporting:** Use the repository's **Security → Advisories → Report a vulnerability** page (if enabled by the maintainer).
- **Private Maintainer Contact:** Contact the repository maintainer directly at `[INSERT_SECURITY_CONTACT_EMAIL]`.

### What to Include

A helpful report should include:

- A clear summary of the vulnerability and its potential impact.
- Affected files, endpoints, or configuration areas.
- Step-by-step reproduction instructions or a minimal proof of concept.
- Any relevant screenshots, logs, or HTTP requests/responses (with real secrets or personal data removed).
- Suggested remediation, if you have one.

## Disclosure Expectations

- Please give the maintainer a reasonable opportunity to investigate and address the issue before any public disclosure.
- All good-faith vulnerability reports will be reviewed and investigated.
- For architecture and authentication details, see [docs/SECURITY.md](docs/SECURITY.md).
