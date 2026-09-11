import { defineConfig } from "@playwright/test";
import base from "./playwright.config";

// Fecha del evento aislada de las suites que ejercitan ventas abiertas.
export default defineConfig({ ...base, testDir: "./tests/post-event", workers: 1 });
