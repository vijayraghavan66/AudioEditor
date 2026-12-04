import {defineConfig} from '@playwright/test';
export default defineConfig({testDir:'./tests',workers:1,timeout:45000,use:{baseURL:`http://127.0.0.1:${process.env.PORT??4317}`,channel:'chrome',trace:'retain-on-failure'}});
