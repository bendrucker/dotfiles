#!/usr/bin/env bash

# Keep this repo's folders in Spotlight's Search Privacy list.
exec bun "$(dirname "$0")/spotlight/exclusions.ts"
