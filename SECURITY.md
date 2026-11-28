# Security policy

## Reporting a vulnerability

Please report security problems privately, not in a public issue: use
[Report a vulnerability](https://github.com/aaronkaminsky/earmark/security/advisories/new)
on this repository's Security tab.

Include what you found, how to reproduce it, and what an attacker could do with it. Earmark is
maintained by one person in their spare time, so expect an acknowledgement within a week or so.

## Supported versions

Only the latest commit on `main` is supported. There are no release branches.

## Scope

Earmark is a single-user, self-hosted app meant to run on your own machine or home network. Its
login is a single password, and it is not hardened for exposure to the open internet. Reports
about the app's own code are welcome; problems that require someone to already have your
password, your `.env`, or access to the machine it runs on are out of scope.
