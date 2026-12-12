# Security policy

## Reporting a vulnerability

Please report it through GitHub's private vulnerability reporting: open the **Security** tab of this
repository and choose **Report a vulnerability**. Do not open a public issue for a vulnerability.

Include what you found, the version or commit, the steps to reproduce it and what an attacker gains.

We read every report and answer it; we do not promise a response time.

## Supported versions

Only the latest 0.1.x release of Fluxor Local receives security fixes.

## Scope

Fluxor Local listens on `127.0.0.1` only and has no authentication unless you set its token variable.
Exposing it to a network without a token is a misconfiguration, not a vulnerability.
