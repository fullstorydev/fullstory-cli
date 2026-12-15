#!/usr/bin/env node
import { launchCLI } from '@fullstory/cli-core';

await launchCLI({ moduleURL: import.meta.url });
