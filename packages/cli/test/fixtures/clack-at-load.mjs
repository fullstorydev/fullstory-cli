// Preloaded with --import: makes the login command import the prompt library as soon as oclif
// loads it, the way a plugin with a top-level import does (login itself imports it only when it
// prompts). CLACK_URL is that library's entry point.
import { register } from 'node:module';

register('./clack-at-load-hooks.mjs', import.meta.url, { data: process.env.CLACK_URL });
