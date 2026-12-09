import { readFileSync } from 'node:fs';
import { Controller, Get, Header } from '@nestjs/common';

// Next to this module in src/ (tests, tsx) and in dist/ (nest-cli.json copies it as an asset).
const html = readFileSync(new URL('./index.html', import.meta.url), 'utf8');

/** Read-only results page: plain HTML + vanilla JS over the public GET endpoints. */
@Controller()
export class UiController {
  @Get()
  @Header('Content-Type', 'text/html; charset=utf-8')
  index(): string {
    return html;
  }
}
