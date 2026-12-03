import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { artifactPath, screenshotPath } from '../helpers/artifacts.mjs';

const server = await createServer({ cacheDir: artifactPath('cache/e2e'), server: { host: '127.0.0.1', port: 0, strictPort: false } });
let browser;
try {
  await server.listen();
  browser = await chromium.launch({ headless: true });
  const url = server.resolvedUrls.local[0];
  async function scenario(settings, run) {
    const context = await browser.newContext();
    await context.addInitScript(settings => {
      localStorage.clear();
      localStorage.setItem('romaji-kana-settings', JSON.stringify({ inputMode: 'romaji',
        conversionMode: 'ghost', inputPauseTiming: 'early', autoSuggest: false, ...settings,
      }));
    }, settings);
    const page = await context.newPage();
    const searches = [];
    await page.route('**/api/tags', route => route.fulfill({ json: { models: [{ name: 'gemma3' }] } }));
    await page.route('**/api/generate', route => {
      const body = route.request().postDataJSON();
      const ids = body.format?.properties?.c?.enum;
      return route.fulfill({ json: { response: JSON.stringify(ids ? { c: ids[0] } : { order: ['candidate-0'] }) } });
    });
    await page.route('**/api/kana-engine', route => {
      const { reading } = route.request().postDataJSON();
      searches.push(reading);
      const candidate = (text, cost) => ({ text, reading, cost, tokens: [{ text, reading,
        from: 0, to: [...reading].length, source: 'mozc', entryId: 'test', lid: 0, rid: 0, wordCost: cost }] });
      return route.fulfill({ json: { candidates: [candidate(reading, 0), candidate('候補', 100)], dictionaryRevision: 'test', truncated: false } });
    });
    try {
      await page.goto(url);
      const editor = page.locator('.cm-content');
      await editor.click();
      await run(page, editor, searches);
    } finally { await context.close(); }
  }

  await scenario({}, async (page, editor, searches) => {
    await page.keyboard.type('ai');
    await page.locator('.cm-ghost-text-suggestion').waitFor();
    await page.keyboard.type('s');
    assert.equal(await page.locator('.cm-ghost-text-suggestion').count(), 0, 'Typing past the target removes the outdated inline candidate immediately');
    assert.equal(await editor.innerText(), 'ais');
    await page.keyboard.type('iteru');
    await page.locator('.cm-ghost-text-suggestion').waitFor();
    assert.equal(searches.at(-1), 'あいしてる');
    assert.ok((await editor.innerText()).startsWith('aisiteru'), 'The entire input precedes the updated inline candidate');
    await page.screenshot({ path: await screenshotPath('test-results/e2e/continued-inline-conversion.png') });
    await page.keyboard.press('Alt+Enter');
    assert.equal(await editor.innerText(), 'あいしてる');
  });
  await scenario({ conversionMode: 'replace' }, async (page, editor) => {
    const readings = [];
    await page.route('**/api/kana-engine', route => {
      const { reading } = route.request().postDataJSON();
      readings.push(reading);
      const text = reading === 'ほん' ? '本' : reading === 'ほんとう' ? '本当' : reading;
      return route.fulfill({ json: { candidates: [{ text, reading, cost: 0,
        tokens: [{ text, reading, from: 0, to: reading.length, source: 'mozc', entryId: 'test', lid: 0, rid: 0, wordCost: 0 }],
      }], dictionaryRevision: 'test', truncated: false } });
    });
    await page.keyboard.type('hon');
    await page.waitForFunction(() => document.querySelector('.cm-content').textContent === '本');
    await page.keyboard.type('tou');
    await page.waitForFunction(() => document.querySelector('.cm-content').textContent === '本当');
    assert.ok(readings.includes('ほんとう'), 'Continuation reuses the source before the pause');
    assert.ok(!readings.includes('とう'), 'A mid-word pause must not split the reading');
    await page.keyboard.type('.hon');
    await page.waitForFunction(() => document.querySelector('.cm-content').textContent === '本当。本');
  });
  await scenario({ conversionMode: 'replace' }, async (page, editor) => {
    await page.keyboard.type('hon');
    await page.waitForFunction(() => document.querySelector('.cm-content').textContent === 'ほん');
    assert.equal(await page.locator('.cm-ghost-text-suggestion').count(), 0);
    await page.keyboard.type('.');
    assert.equal(await editor.innerText(), 'ほん。', 'Punctuation still converts after a pause commit');
  });
  await scenario({ conversionMode: 'replace' }, async (page, editor) => {
    const entries = new Map([
      ['おねがします', [['尾根', 'おね'], ['がします', 'がします']]],
      ['おねがいます', [['お願い', 'おねがい'], ['ます', 'ます']]],
      ['おねがいします', [['お願いします', 'おねがいします']]],
    ]);
    await page.route('**/api/kana-engine', route => {
      const { reading } = route.request().postDataJSON();
      const words = entries.get(reading);
      let offset = 0;
      return route.fulfill({ json: { candidates: words ? [{ text: words.map(([text]) => text).join(''), reading, cost: 100,
        tokens: words.map(([text, kana]) => {
          const from = offset;
          offset += kana.length;
          return { text, reading: kana, from, to: offset, source: 'mozc', entryId: 'test', lid: 0, rid: 0, wordCost: 100 };
        }) }] : [],
      dictionaryRevision: 'test', truncated: false } });
    });
    for (const input of ['onegasimasu', 'onegaimasu', 'onegaisimas']) {
      await page.keyboard.press('Control+A');
      await page.keyboard.press('Backspace');
      await page.keyboard.type(input);
      await page.waitForFunction(() => document.querySelector('.cm-content').textContent === 'お願いします');
      assert.equal(await page.locator('.cm-ghost-text-suggestion').count(), 0);
      await page.keyboard.type('.tugi');
      await page.waitForFunction(() => document.querySelector('.cm-content').textContent === 'お願いします。tugi');
    }
  });
  await scenario({ conversionMode: 'replace', triggers: { typing: false } }, async (page, editor) => {
    const entries = new Map([['あんをおねがします', '案をおねがします'], ['あんをおねがいします', '案をお願いします']]);
    await page.route('**/api/kana-engine', route => {
      const { reading } = route.request().postDataJSON();
      const text = entries.get(reading);
      return route.fulfill({ json: { candidates: text ? [{ text, reading, cost: 100,
        tokens: [{ text, reading, from: 0, to: [...reading].length, source: 'mozc', entryId: 'test', lid: 0, rid: 0, wordCost: 100 }] }] : [],
      dictionaryRevision: 'test', truncated: false } });
    });
    let release;
    const ready = new Promise(resolve => { release = resolve; });
    let selected;
    await page.route('**/api/generate', async route => {
      const body = route.request().postDataJSON();
      if (!body.format?.properties?.c) return route.fallback();
      const repair = JSON.parse(body.prompt).candidates.find(candidate => candidate.text === '案をお願いします。');
      assert.ok(repair);
      selected = repair.id;
      await ready;
      return route.fulfill({ json: { response: JSON.stringify({ c: repair.id }) } });
    });
    await page.keyboard.type('annwoonegasimasu.tugi');
    await page.waitForFunction(() => document.querySelector('.cm-content').textContent === '案をおねがします。tugi');
    assert.match(selected, /^[a-z]$/);
    release();
    await page.waitForTimeout(150);
    assert.equal(await editor.innerText(), '案をおねがします。tugi');
    await page.keyboard.press('Control+/');
    await page.getByRole('dialog', { name: 'ほかの候補', exact: true }).getByRole('button', { name: /案をお願いします。.*追加候補/ }).waitFor();
  });
  await scenario({ triggers: { typing: false, space: true } }, async (page, editor) => {
    let release;
    const ready = new Promise(resolve => { release = resolve; });
    await page.route('**/api/generate', async route => {
      const body = route.request().postDataJSON();
      if (!body.format?.properties?.c) return route.fallback();
      const normal = JSON.parse(body.prompt).candidates.find(candidate => candidate.text === 'ほん。');
      assert.ok(normal);
      await ready;
      return route.fulfill({ json: { response: JSON.stringify({ c: normal.id }) } });
    });
    await page.keyboard.type('hon.yomu ');
    const newer = page.locator('.cm-ghost-text-suggestion').filter({ hasText: 'よむ' });
    await newer.waitFor();
    release();
    await page.getByRole('button', { name: /履歴を開く/ }).click();
    const saved = page.locator('.history-item').filter({ hasText: 'ほん。' });
    await saved.waitFor();
    assert.equal(await newer.count(), 1, 'An earlier result must not replace the newer prediction');
    await saved.getByRole('button', { name: 'ほかの候補', exact: true }).click();
    await page.getByRole('dialog', { name: 'ほかの候補', exact: true }).getByRole('button', { name: /^ほん。/ }).click();
    assert.equal(await editor.innerText(), 'ほん。yomu ');
  });
  const selectedCandidateFailures = [];
  for (const entry of ['ghost', 'recent', 'history']) for (const trigger of [',', '.', ' ', 'Enter', 'pause']) {
    await scenario({ conversionMode: entry === 'ghost' ? 'ghost' : 'replace', triggers: { typing: entry === 'ghost', space: true, enter: true } }, async (page, editor, searches) => {
      await page.route('**/api/kana-engine', route => {
        const { reading } = route.request().postDataJSON();
        searches.push(reading);
        const candidates = ['公開のときだ', '航海のときだ'].map((text, index) => ({
          text, reading, cost: index * 100, tokens: [{ text, reading, from: 0, to: [...reading].length,
            source: 'mozc', entryId: text, lid: 0, rid: 0, wordCost: index * 100 }],
        }));
        return route.fulfill({ json: { candidates, dictionaryRevision: 'test', truncated: false } });
      });
      await page.keyboard.insertText('さあ船出のときだ、');
      await page.keyboard.type('koukainotokida');
      if (entry === 'ghost') {
        await page.locator('.cm-ghost-text-suggestion').filter({ hasText: '公開のときだ' }).waitFor();
        await page.getByRole('group', { name: '変換候補', exact: true }).getByRole('button', { name: 'ほかの候補', exact: true }).click();
      } else {
        await page.keyboard.press('Control+Enter');
        await page.waitForFunction(() => document.querySelector('.cm-content').textContent.endsWith('公開のときだ'));
        if (entry === 'recent') {
          await page.getByRole('status').filter({ hasText: '変換しました。' }).waitFor();
          await page.keyboard.press('Control+/');
        } else {
          await page.getByRole('button', { name: /履歴を開く/ }).click();
          await page.locator('.history-item').getByRole('button', { name: 'ほかの候補' }).click();
        }
      }
      const list = page.getByRole('dialog', { name: 'ほかの候補', exact: true });
      await list.getByRole('button', { name: '航海のときだ', exact: true }).click({ timeout: 3000 }).catch(async error => {
        throw new Error(`${entry}/${JSON.stringify(trigger)}: ${await editor.innerText()} | ${await list.allTextContents()}`, { cause: error });
      });
      assert.equal(await editor.innerText(), 'さあ船出のときだ、航海のときだ', 'Click adopts the chosen candidate directly');
      const previousSearches = searches.length;
      if (trigger === 'Enter') await page.keyboard.press('Enter');
      else if (trigger !== 'pause') await page.keyboard.type(trigger);
      await page.waitForTimeout(700);
      try {
        const suffix = trigger === 'pause' || trigger === ' ' ? '' : trigger === 'Enter' ? '\n' : trigger;
        const text = (await editor.locator('.cm-line').allTextContents()).join('\n');
        assert.equal(text, `さあ船出のときだ、航海のときだ${suffix}`);
        const preview = page.locator('.cm-ghost-text-suggestion');
        if (trigger === ' ') assert.equal(await preview.textContent({ timeout: 3000 }), '公開のときだ');
        else assert.equal(await preview.count(), 0);
        assert.equal(searches.length, previousSearches, 'Adoption must not start another conversion');
      } catch (error) { selectedCandidateFailures.push(`${entry}/${JSON.stringify(trigger)}: ${error.message}`); }
    });
  }
  assert.deepEqual(selectedCandidateFailures, []);

  await scenario({ triggers: { typing: true, space: false } }, async (page, _editor, searches) => {
    await page.keyboard.type('hon ');
    await page.waitForTimeout(100);
    assert.equal(searches.length, 0, 'Disabled Space must not request immediately');
    await page.locator('.cm-ghost-text-suggestion').waitFor();
    assert.equal(searches.length, 1, 'Pause still generates when Space is disabled');
  });
  await scenario({ triggers: { typing: false, space: true } }, async (page, _editor, searches) => {
    await page.keyboard.type('hon');
    await page.waitForTimeout(600);
    assert.equal(searches.length, 0, 'Disabled pause must not generate');
    await page.keyboard.type(' ');
    await page.locator('.cm-ghost-text-suggestion').waitFor();
    assert.equal(searches.length, 1, 'Space works independently of pause');
  });
  for (const conversionMode of ['replace', 'ghost']) {
    await scenario({ conversionMode }, async (page, editor, searches) => {
      const preview = page.locator('.cm-ghost-text-suggestion');
      await page.keyboard.type('hon');
      if (conversionMode === 'ghost') {
        await preview.waitFor();
        await page.keyboard.press('Tab');
      }
      await page.waitForFunction(() => document.querySelector('.cm-content').textContent === 'ほん');
      const searchCount = searches.length;

      await page.keyboard.press('Space');
      await preview.waitFor();
      assert.equal(await preview.textContent(), '候補');
      assert.equal(await editor.innerText(), 'ほん');
      await page.keyboard.press('Space');
      assert.equal(await preview.textContent(), 'ほん', 'Space wraps through the original candidate');
      await page.keyboard.press('Escape');
      assert.equal(await preview.count(), 0);
      await page.keyboard.press('Space');
      await page.keyboard.press('Tab');
      assert.equal(await editor.innerText(), '候補');
      assert.equal(searches.length, searchCount, 'Browsing committed candidates reuses the stored session');

      await page.keyboard.press('Home');
      await page.keyboard.press('Space');
      assert.equal(await editor.textContent(), ' 候補', 'Space away from the latest conversion inserts a space');
    });
  }
  for (const inputMode of ['romaji', 'kana']) {
    await scenario({ inputMode, conversionMode: 'replace', triggers: { typing: false, space: true } }, async (page, editor, searches) => {
      const input = 'kaiginojkanwokaenaidekudasai';
      const text = '会議の時間を変えないでください';
      let proposals = 0;
      await page.route('**/api/generate', route => {
        const body = route.request().postDataJSON();
        if (body.prompt === 'ok') return route.fulfill({ json: { response: 'ok' } });
        assert.deepEqual(body.format.required, ['candidates']);
        proposals++;
        return route.fulfill({ json: { response: JSON.stringify({ candidates: [
          { convertedText: text, completedKana: 'かいぎのじかんをかえないでください' },
        ] }) } });
      });
      await page.route('**/api/kana-engine', route => {
        const body = route.request().postDataJSON();
        if (body.operation !== 'verify') return route.fallback();
        return route.fulfill({ json: { status: 'verified' } });
      });
      await page.keyboard.type(input);
      const original = await editor.textContent();
      await page.keyboard.press('Space');
      await page.getByRole('button', { name: `${text} を採用`, exact: true }).waitFor();
      assert.equal(await editor.textContent(), original);
      await page.keyboard.press('Tab');
      assert.equal(await editor.innerText(), text);
      assert.equal(proposals, 1);
      assert.deepEqual(searches, [], 'Incomplete mechanical reading goes directly to speculation');
    });
  }
  for (const entry of ['ghost', 'recent', 'history']) {
    await scenario({ autoConvert: false, conversionMode: entry === 'ghost' ? 'ghost' : 'replace' }, async (page, editor) => {
      await page.route('**/api/kana-engine', route => {
        const request = route.request().postDataJSON();
        if (request.operation === 'verify') return route.fulfill({ json: { status: 'verified' } });
        return route.fulfill({ json: { candidates: request.reading === 'かくに' ? [{ text: '角煮', reading: 'かくに', cost: 100,
          tokens: [{ text: '角煮', reading: 'かくに', from: 0, to: 3, source: 'mozc', entryId: 'test', lid: 0, rid: 0, wordCost: 100 }] }] : [],
          dictionaryRevision: 'test', truncated: false } });
      });
      let proposals = 0;
      await page.route('**/api/generate', route => {
        const body = route.request().postDataJSON();
        if (body.prompt === 'ok') return route.fulfill({ json: { response: 'ok' } });
        // The current request sends the reading and nearby context. Rejected
        // surfaces are enforced locally; the scenarios below check behavior.
        assert.deepEqual(body.format.required, ['candidates']);
        assert.match(body.prompt, /かくに/);
        assert.ok(!body.prompt.includes('角煮'));
        assert.match(body.prompt, /資料を/);
        assert.match(body.prompt, /してください。/);
        proposals++;
        return route.fulfill({ json: { response: JSON.stringify({ candidates: [entry === 'recent'
          ? { convertedText: '角煮', completedKana: 'かくに' }
          : { convertedText: '確認', completedKana: 'かくにん' }] }) } });
      });
      await page.keyboard.insertText('資料をkakuniしてください。');
      await page.keyboard.press('Control+Home');
      for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowRight');
      for (let i = 0; i < 6; i++) await page.keyboard.press('Shift+ArrowRight');
      await page.keyboard.press('Control+Enter');
      if (entry === 'ghost') await page.locator('.cm-ghost-text-suggestion').waitFor();
      else {
        await page.waitForFunction(() => document.querySelector('.cm-content').textContent === '資料を角煮してください。');
        await page.getByText('変換しました。Space で別候補を表示できます。', { exact: true }).waitFor();
      }
      assert.equal(proposals, 0, 'A valid ordinary conversion must not automatically speculate');
      if (entry === 'history') await page.getByRole('button', { name: /履歴を開く/ }).click();
      const action = entry === 'ghost' ? page.getByRole('group', { name: '変換候補', exact: true }).getByRole('button', { name: 'ほかの候補', exact: true })
        : entry === 'recent' ? null
        : page.locator('.history-item').getByRole('button', { name: 'ほかの候補' });
      if (action) await action.click();
      else await page.keyboard.press('Control+/');
      const list = page.getByRole('dialog', { name: 'ほかの候補', exact: true });
      await list.waitFor({ timeout: 5000 }).catch(async error => {
        throw new Error(`${entry}: ${await editor.innerText()} | ${await page.locator('.status-message').textContent()}`, { cause: error });
      });
      assert.equal(proposals, 0, 'Opening the list must not speculate');
      if (entry === 'ghost') {
        await page.keyboard.press('Escape');
        assert.equal(await list.count(), 0, 'Escape must close only the list');
        assert.equal(await page.locator('.cm-ghost-text-suggestion').textContent(), '角煮');
        await action.click();
        await page.setViewportSize({ width: 390, height: 520 });
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
        assert.notEqual(await list.evaluate(element => getComputedStyle(element).backgroundColor), 'rgba(0, 0, 0, 0)', 'The candidate list must have an opaque surface');
        await page.screenshot({ path: await screenshotPath('test-results/prototypes/inline/candidate-list-mobile.png'), fullPage: true });
      }
      await list.getByRole('button', { name: '読みも含めて見直す', exact: true }).click();
      if (entry === 'recent') {
        await page.getByText('意図に合う推測候補を作れませんでした。本文は変更していません。', { exact: true }).first().waitFor();
        assert.equal(await editor.innerText(), '資料を角煮してください。');
        assert.equal(await page.locator('.cm-ghost-text-suggestion').count(), 0);
      } else {
        await page.getByRole('button', { name: '確認 を採用', exact: true }).waitFor();
        await page.getByText('置き換える範囲と読み', { exact: true }).click();
        assert.match(await page.locator('.speculation-suggestions details').textContent(), /かくにん/s);
        const doc = await editor.evaluate(element => { const clone = element.cloneNode(true); clone.querySelectorAll('.cm-ghost-text').forEach(e => e.remove()); return clone.textContent; });
        assert.equal(doc, entry === 'ghost' ? '資料をkakuniしてください。' : '資料を角煮してください。', 'Speculation must await explicit acceptance even in replace mode');
        await page.setViewportSize({ width: 390, height: 520 });
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
        if (entry === 'ghost') await page.screenshot({ path: await screenshotPath('test-results/e2e/triggers-speculate-mobile.png'), fullPage: true });
        await editor.focus();
        await page.keyboard.press('Tab');
        assert.equal(await editor.innerText(), '資料を確認してください。');
      }
      assert.equal(proposals, 1, 'Explicit reinterpretation must issue only one proposal');
    });
  }
  await scenario({ autoConvert: false }, async (page, editor) => {
    await page.route('**/api/kana-engine', route => {
      const body = route.request().postDataJSON();
      if (body.operation === 'verify') return route.fulfill({ json: { status: 'verified' } });
      const text = '講師は終わらなかった';
      return route.fulfill({ json: { candidates: [{ text, reading: body.reading, cost: 100,
        tokens: [{ text, reading: body.reading, from: 0, to: [...body.reading].length,
          source: 'mozc', entryId: 'fixture', lid: 0, rid: 0, wordCost: 100 }] }], truncated: false, dictionaryRevision: 'test' } });
    });
    let proposals = 0;
    await page.route('**/api/generate', route => {
      const body = route.request().postDataJSON();
      if (body.prompt === 'ok') return route.fulfill({ json: { response: 'ok' } });
      if (body.format?.properties?.c) return route.fallback();
      const editableIds = body.format.properties.candidates.items.properties.segments.items.properties.id.enum;
      assert.equal(editableIds.length, 1);
      assert.match(body.prompt, /XR-34/);
      assert.ok(!body.prompt.includes('講師'));
      proposals++;
      return route.fulfill({ json: { response: JSON.stringify({ candidates: [{ segments: [{ id: editableIds[0],
        convertedText: '更新は終わらなかった。', completedKana: 'こうしんはおわらなかった。' }] }] }) } });
    });
    const source = '`XR-34` no koushihaowaranakatta.';
    await editor.click(); await page.keyboard.insertText(source);
    await page.keyboard.press('Control+Enter');
    await page.locator('.cm-ghost-text-suggestion').waitFor();
    await page.keyboard.press('Control+/');
    await page.getByRole('dialog', { name: 'ほかの候補', exact: true }).getByRole('button', { name: '読みも含めて見直す', exact: true }).click();
    await page.getByRole('button', { name: 'XR-34の更新は終わらなかった。 を採用', exact: true }).waitFor();
    const documentText = await editor.evaluate(element => {
      const clone = element.cloneNode(true);
      clone.querySelectorAll('.cm-ghost-text').forEach(widget => widget.remove());
      return clone.textContent;
    });
    assert.equal(documentText, source, 'Reconstructed protected output must remain a preview');
    await editor.focus(); await page.keyboard.press('Tab');
    assert.equal(await editor.innerText(), 'XR-34の更新は終わらなかった。');
    assert.equal(proposals, 1);
  });
  await scenario({ triggers: { typing: true, space: true } }, async (page, editor, searches) => {
    await editor.evaluate(element => {
      const data = new DataTransfer();
      data.setData('text/plain', 'hon.');
      element.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
    });
    await page.waitForTimeout(600);
    assert.equal(await editor.innerText(), 'hon.');
    assert.equal(searches.length, 0, 'Paste must not generate or replace text');
    await page.keyboard.press('Control+Enter');
    await page.locator('.cm-ghost-text-suggestion').waitFor();
    assert.ok(searches.length > 0, 'Pasted text remains manually convertible');
  });
  await scenario({}, async (page, editor, searches) => {
    await editor.dispatchEvent('compositionstart');
    await page.keyboard.type('hon.');
    await editor.dispatchEvent('compositionend');
    await page.waitForTimeout(600);
    assert.equal(searches.length, 0, 'IME edits must not start punctuation or pause conversion');
  });
  await scenario({ autoConvert: false }, async (page, editor) => {
    let release;
    const requested = new Promise(resolve => {
      page.route('**/api/generate', async route => {
        if (route.request().postDataJSON().prompt === 'ok') return route.fulfill({ json: { response: 'ok' } });
        resolve();
        await new Promise(done => { release = done; });
        await route.fulfill({ json: { response: '{"order":["candidate-1","candidate-0"]}' } });
      });
    });
    await page.keyboard.type('mae\nhon');
    await page.keyboard.press('Control+Enter');
    await page.locator('.cm-ghost-text-suggestion').waitFor();
    await requested;
    await page.keyboard.press('ArrowUp');
    assert.equal(await page.locator('.cm-ghost-text-suggestion').count(), 0, 'Moving to another line dismisses the candidate');
    release();
    await page.waitForTimeout(200);
    assert.equal(await page.locator('.cm-ghost-text-suggestion').count(), 0, 'Late ranking must not restore a candidate after cursor movement');
    await page.keyboard.press('Alt+Enter');
    assert.equal(await editor.innerText(), 'mae\nhon', 'Alt+Enter must not accept a candidate dismissed by cursor movement');
  });
  await scenario({ autoConvert: false }, async (page, editor) => {
    await page.keyboard.type('hon');
    await page.keyboard.press('Control+Enter');
    await page.locator('.cm-ghost-text-suggestion').waitFor();
    await page.keyboard.press('Alt+Enter');
    await page.getByRole('button', { name: /履歴を開く/ }).click();
    await page.locator('.history-item.success').hover();
    await page.locator('.cm-history-preview').waitFor();
    await editor.focus();
    await page.keyboard.press('Alt+Enter');
    assert.equal(await page.locator('.history-item.success').count(), 1, 'Alt+Enter on a history preview must not record another acceptance');
    assert.equal(await page.locator('.cm-ghost-text-suggestion').count(), 0);
  });
  await scenario({ autoConvert: false }, async (page, _editor, searches) => {
    await page.keyboard.type('mae\n```\ncode\n```\nato');
    await page.keyboard.press('Control+A');
    await page.keyboard.press('Control+Enter');
    await page.waitForTimeout(150);
    assert.equal(searches.length, 0, 'A selection containing a fence must be rejected');
    await page.keyboard.type('nedanwa1.5endesu.');
    await page.keyboard.press('Control+Enter');
    await page.locator('.cm-ghost-source').waitFor();
    assert.equal(await page.locator('.cm-ghost-source').textContent(), 'nedanwa1.5endesu.');
    assert.match(await page.locator('.cm-ghost-text-suggestion').textContent(), /1\.5/);
  });
  for (const succeeds of [false, true]) {
    await scenario({ autoConvert: false }, async (page, editor) => {
      const stages = [];
      await page.route('**/api/kana-engine', route => route.fulfill({ json: { candidates: [], dictionaryRevision: 'test', truncated: false } }));
      await page.route('**/api/generate', route => {
        const body = route.request().postDataJSON();
        if (body.prompt === 'ok') return route.fulfill({ json: { response: 'ok' } });
        // Automatic rescue stops at correction; explicit reinterpretation is
        // exercised separately above through the user-facing actions.
        stages.push('correction');
        return route.fulfill({ json: { response: JSON.stringify({ convertedText: succeeds ? '本' : 'ほん', completedKana: 'ほん' }) } });
      });
      await page.keyboard.type('hon');
      await page.keyboard.press('Control+Enter');
      if (succeeds) {
        await page.locator('.cm-ghost-text-suggestion').waitFor();
        assert.equal(await editor.innerText().then(text => text.startsWith('hon')), true);
        assert.match(await page.locator('.conversion-kind').textContent(), /修正候補/);
        await page.keyboard.press('Alt+Enter');
        assert.equal(await editor.innerText(), '本');
      } else {
        await page.getByText('通常変換・誤字修正で候補が得られなかったため、ローマ字を残しました。', { exact: true }).first().waitFor();
        assert.equal(await editor.innerText(), 'hon');
        assert.equal(await page.locator('.cm-ghost-text-suggestion').count(), 0);
      }
      assert.deepEqual(stages, ['correction']);
    });
  }
  for (const [mode, cancel] of [['ghost', false], ['ghost', true], ['replace', false], ['replace', true]]) {
    await scenario({ autoConvert: false, conversionMode: mode }, async (page, editor) => {
      const reading = 'かいぎのじかんをかえないでください';
      const text = '会議の時間を変えないでください';
      await page.route('**/api/kana-engine', route => {
        const requested = route.request().postDataJSON().reading;
        return route.fulfill({ json: { candidates: requested === reading ? [{ text, reading, cost: 100,
          tokens: [{ text, reading, from: 0, to: [...reading].length, source: 'mozc', entryId: 'test', lid: 0, rid: 0, wordCost: 100 }] }] : [],
          dictionaryRevision: 'test', truncated: false } });
      });
      let release;
      let sawSelection;
      const selection = new Promise(resolve => { sawSelection = resolve; });
      await page.route('**/api/generate', async route => {
        const body = route.request().postDataJSON();
        if (body.prompt === 'ok') return route.fulfill({ json: { response: 'ok' } });
        const prompt = JSON.parse(body.prompt);
        assert.equal(prompt.originalInput, 'kaiginojkanwokaenaidekudasai.');
        assert.equal(prompt.candidates[0].kind, 'correction');
        sawSelection();
        await new Promise(resolve => { release = resolve; });
        await route.fulfill({ json: { response: JSON.stringify({ order: [prompt.candidates[0].id] }) } });
      });
      await page.keyboard.type('kaiginojkanwokaenaidekudasai.');
      await page.keyboard.press('Control+Enter');
      await selection;
      assert.equal(await editor.innerText(), 'kaiginojkanwokaenaidekudasai.', 'Dictionary repair must not replace the original while ranking');
      if (cancel) {
        await page.keyboard.press('Backspace');
      }
      release();
      if (cancel) {
        await page.waitForTimeout(200);
        assert.equal(await page.locator('.cm-ghost-text-suggestion').count(), 0, 'Canceled correction must not reappear');
        assert.equal(await editor.innerText(), 'kaiginojkanwokaenaidekudasai');
      } else if (mode === 'replace') {
        await page.waitForFunction(expected => document.querySelector('.cm-content').textContent === expected, `${text}。`);
        assert.equal(await page.locator('.cm-ghost-text-suggestion').count(), 0, 'Verified repair is applied after ranking');
      } else {
        await page.locator('.cm-ghost-text-suggestion').waitFor();
        assert.match(await page.locator('.conversion-kind').textContent(), /誤字修正候補/);
        await page.keyboard.press('Alt+Enter');
        assert.equal(await editor.innerText(), `${text}。`);
      }
    });
  }
  console.log('Conversion trigger E2E passed: selected candidate punctuation commits, pause/Space, paste, IME, ghost dismissal, history previews, fences, numeric ranges, ordered rescue and user-requested speculation.');
} finally { await browser?.close(); await server.close(); }
