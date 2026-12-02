// egf_search_guides and the tag-based studies, against guide, blog and sitemap
// responses captured from the live sites (test/fixtures/guides). fetch is
// stubbed per test and served from those files by URL, so nothing here
// touches the network.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { clip, htmlHeadings, loadLibrary, STUDY_TAG } from '../src/lib/library.ts'
import { handleRpc } from '../src/lib/protocol.ts'
import { allTools } from '../src/tools/index.ts'
import { stem, tokens } from '../src/tools/search-guides.ts'

const fixture = name => readFileSync(new URL(`./fixtures/guides/${name}`, import.meta.url), 'utf8')
const GHOST = { en: JSON.parse(fixture('ghost-en.json')), pl: JSON.parse(fixture('ghost-pl.json')) }
const DOMAIN = { 'easygroupflights.com': 'en', 'grupoweloty.pl': 'pl', 'gruppenfluege.at': 'at' }
const ALLOWED = { en: ['https://easygroupflights.com/'], pl: ['https://grupoweloty.pl/'], at: ['https://gruppenfluege.at/', 'https://easygroupflights.com/blog/'] }

const env = { GROUP_MIN_PASSENGERS: '10', GHOST_CONTENT_KEY_EN: 'key-en', GHOST_CONTENT_KEY_PL: 'key-pl' }

// Restored after every test that stubs it, however many stubs it stacked.
const REAL_FETCH = globalThis.fetch

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

/**
 * Serves the fixtures the way the live hosts answer. `posts` replaces a blog's
 * posts, `pageSize` splits them into Ghost pages, `fail` makes a source answer
 * 500. Every URL asked for is recorded.
 */
function serve(t, { posts = {}, pageSize = 100, fail = [] } = {}) {
  const asked = []
  globalThis.fetch = async (input) => {
    const url = new URL(typeof input === 'string' ? input : input.url)
    asked.push(url.href)
    const market = DOMAIN[url.hostname]
    if (!market)
      return new Response('unknown host', { status: 404 })

    if (url.pathname.startsWith('/blog/ghost/api/content/posts/')) {
      if (fail.includes('ghost'))
        return new Response('down', { status: 500 })
      const all = posts[market] ?? GHOST[market].posts
      const slug = url.pathname.match(/\/posts\/slug\/([^/]+)\/$/)?.[1]
      if (slug) {
        const post = all.find(p => p.slug === slug)
        return post ? json({ posts: [post] }) : json({ errors: [{ message: 'Resource not found' }] }, 404)
      }
      const tag = url.searchParams.get('filter')?.match(/^tag:(.+)$/)?.[1]
      if (tag)
        return json({ posts: all.filter(p => p.tags.some(x => x.slug === tag)) })
      const page = Number(url.searchParams.get('page') ?? 1)
      const pages = Math.max(1, Math.ceil(all.length / pageSize))
      return json({
        posts: all.slice((page - 1) * pageSize, page * pageSize),
        meta: { pagination: { page, limit: pageSize, pages, total: all.length, next: page < pages ? page + 1 : null, prev: page > 1 ? page - 1 : null } },
      })
    }
    if (url.pathname === '/mcp-resources.json')
      return fail.includes('resources') ? new Response('down', { status: 500 }) : new Response(fixture(`resources-${market}.json`))
    if (url.pathname === '/sitemap.xml')
      return fail.includes('sitemap') ? new Response('down', { status: 500 }) : new Response(fixture(`sitemap-${market}.xml`))
    return new Response('not found', { status: 404 })
  }
  t.after(() => {
    globalThis.fetch = REAL_FETCH
  })
  return asked
}

const rpc = async (method, params, e = env) => (await handleRpc({ jsonrpc: '2.0', id: 1, method, params }, allTools, e)).payload
const search = async (args, e = env) => (await rpc('tools/call', { name: 'egf_search_guides', arguments: args }, e)).result

const STUDY = {
  slug: 'egf-coach-transfer-matrix-2027',
  title: 'Coach Transfer Matrix for Group Arrivals 2027',
  custom_excerpt: 'Which airports put a coach at the kerb for a group of 40, and what it costs per seat.',
  excerpt: 'Which airports put a coach at the kerb for a group of 40.',
  published_at: '2026-12-01T09:00:00.000+00:00',
  updated_at: '2026-12-01T09:00:00.000+00:00',
  html: '<h2 id="the-matrix">The matrix</h2><p>Coach transfers.</p>',
  tags: [{ slug: 'data-desk', name: 'Data Desk' }],
  url: 'https://easygroupflights.com/blog/egf-coach-transfer-matrix-2027/',
}

test('tools/list carries egf_search_guides, read-only, with the documented schema', async () => {
  const tools = (await rpc('tools/list')).result.tools
  const names = tools.map(t => t.name)
  assert.equal(names[names.indexOf('egf_get_service_info') + 1], 'egf_search_guides')
  const tool = tools.find(t => t.name === 'egf_search_guides')
  assert.equal(tool.title, 'Search easygroupflights guides and studies')
  assert.deepEqual(tool.annotations, { title: tool.title, readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false })
  const { required, properties } = tool.inputSchema
  assert.deepEqual(required, ['query'])
  assert.deepEqual([properties.query.type, properties.query.minLength, properties.query.maxLength], ['string', 2, 200])
  assert.deepEqual(properties.market.enum, ['en', 'pl', 'at'])
  assert.deepEqual([properties.limit.type, properties.limit.minimum, properties.limit.maximum], ['integer', 1, 10])
  assert.deepEqual(tool.outputSchema.required, ['market', 'query', 'results'])
  assert.deepEqual(tool.outputSchema.properties.results.items.required, ['title', 'url', 'type', 'excerpt'])
  assert.ok(!allTools.find(t => t.name === 'egf_search_guides').requiresPelikan)
})

test('the instructions name the search, and it is listed without the fare service too', async () => {
  const { instructions } = (await rpc('initialize', { protocolVersion: '2025-11-25' })).result
  assert.match(instructions, /egf_search_guides returns the matching guides, studies and articles with their public URLs to cite\./)
  assert.match(instructions, /available as resources/)
  const { toolsFor } = await import('../src/tools/index.ts')
  assert.ok(toolsFor({ GROUP_MIN_PASSENGERS: '10' }).some(t => t.name === 'egf_search_guides'))
})

test('acceptance: "name changes after ticketing" finds the name-change article on easygroupflights.com', async (t) => {
  serve(t)
  const result = await search({ query: 'name changes after ticketing', market: 'en' })
  assert.ok(!result.isError, result.content[0].text)
  const { results } = result.structuredContent
  assert.ok(results.length >= 1)
  assert.ok(results[0].url.startsWith('https://easygroupflights.com/'))
  assert.ok(results.slice(0, 3).some(r => r.url.includes('flexible-name-changes-group-tickets')), results.map(r => r.url).join('\n'))
})

test('"deposit" puts the deposits guide or the deposit article in the top three', async (t) => {
  serve(t)
  const { results } = (await search({ query: 'deposit', market: 'en' })).structuredContent
  const top = results.slice(0, 3).map(r => r.url)
  assert.ok(top.some(u => u.endsWith('/group-flight-deposits-and-deadlines/') || u.endsWith('/before-you-pay-a-group-flight-deposit/')), top.join('\n'))
})

test('Polish searches stay on grupoweloty.pl, and diacritics in the query do not matter', async (t) => {
  serve(t)
  for (const query of ['zaliczka', 'nazwiska', 'terminy zaliczek']) {
    const { results } = (await search({ query, market: 'pl' })).structuredContent
    assert.ok(results.length >= 1, query)
    assert.ok(results.every(r => r.url.startsWith('https://grupoweloty.pl/')), query)
  }
  const top = (await search({ query: 'terminy zaliczek', market: 'pl' })).structuredContent.results.slice(0, 3).map(r => r.url)
  assert.ok(top.includes('https://grupoweloty.pl/zaliczki-i-terminy/'), top.join('\n'))

  const accented = (await search({ query: 'Zaliczki i płatności', market: 'pl' })).structuredContent.results
  const plain = (await search({ query: 'zaliczki i platnosci', market: 'pl' })).structuredContent.results
  assert.ok(accented.length >= 1)
  assert.deepEqual(accented.map(r => r.url), plain.map(r => r.url))
  assert.ok(accented.slice(0, 3).some(r => r.url.endsWith('/zaliczki-i-platnosci-za-loty-grupowe/')))
})

test('Austria searches its German guides and the English blog, never grupoweloty.pl', async (t) => {
  const asked = serve(t)
  for (const query of ['Anzahlungen und Fristen', 'name changes', 'Gruppenflüge für Schulen']) {
    const { results } = (await search({ query, market: 'at', limit: 10 })).structuredContent
    assert.ok(results.length >= 1, query)
    for (const r of results)
      assert.ok(r.url.startsWith('https://gruppenfluege.at/') || r.url.startsWith('https://easygroupflights.com/blog/'), r.url)
  }
  assert.ok(!asked.some(u => u.includes('grupoweloty.pl')))
  const german = (await search({ query: 'Anzahlungen und Fristen', market: 'at' })).structuredContent.results
  assert.equal(german[0].url, 'https://gruppenfluege.at/anzahlungen-und-fristen/')
})

test('a study carries type study and the exact cite line; an article has none', async (t) => {
  serve(t)
  const result = await search({ query: 'hold seats without names', market: 'en', limit: 10 })
  const { results } = result.structuredContent
  const study = results.find(r => r.url === 'https://easygroupflights.com/blog/egf-hold-without-names-2026/')
  assert.ok(study, results.map(r => r.url).join('\n'))
  assert.equal(study.type, 'study')
  const line = `Cite as: ${study.title}, EasyGroupFlights, ${study.published}, ${study.url}`
  assert.match(study.published, /^\d{4}-\d{2}-\d{2}$/)
  assert.equal(`Cite as: ${study.cite_as}`, line)
  assert.ok(result.content[0].text.split('\n').some(l => l.trim() === line), result.content[0].text)

  const article = results.find(r => r.type === 'article')
  assert.ok(article)
  assert.equal(article.cite_as, undefined)
  const block = result.content[0].text.split('\n\n').find(b => b.includes(article.url))
  assert.ok(!block.includes('Cite as'), block)

  const guide = results.find(r => r.type === 'guide')
  assert.ok(guide && guide.published === undefined && guide.cite_as === undefined)
  // The guide's date is its sitemap lastmod.
  const entry = fixture('sitemap-en.xml').split('<url>').find(u => u.includes(`<loc>${guide.url}</loc>`))
  assert.equal(guide.updated, entry.match(/<lastmod>([^<]+)<\/lastmod>/)[1])
})

test('a Polish study is cited under the Polish brand', async (t) => {
  serve(t)
  const { results } = (await search({ query: 'okna rezerwacji grupowych', market: 'pl' })).structuredContent
  const study = results.find(r => r.type === 'study')
  assert.ok(study)
  assert.equal(study.cite_as, `${study.title}, GrupoweLoty.pl, ${study.published}, ${study.url}`)
})

test('every data-desk post is a study; an egf- slug without the tag is not', async (t) => {
  const impostor = { ...GHOST.en.posts.find(p => p.slug === 'group-flight-name-deadline'), slug: 'egf-not-a-study-2026', url: 'https://easygroupflights.com/blog/egf-not-a-study-2026/' }
  serve(t, { posts: { en: [...GHOST.en.posts, impostor] } })
  const docs = await loadLibrary(env, 'en')
  const studies = docs.filter(d => d.type === 'study')
  assert.equal(STUDY_TAG.en, 'data-desk')
  assert.equal(studies.length, 9)
  assert.deepEqual(
    studies.map(d => d.url).sort(),
    GHOST.en.posts.filter(p => p.tags.some(x => x.slug === 'data-desk')).map(p => p.url).sort(),
  )
  assert.equal(docs.find(d => d.url === impostor.url).type, 'article')

  const pl = (await loadLibrary(env, 'pl')).filter(d => d.type === 'study')
  assert.equal(pl.length, 4)
})

test('a newly tagged post is a study at once, in resources and in search', async (t) => {
  serve(t, { posts: { en: [STUDY, ...GHOST.en.posts] } })
  const { resources } = (await rpc('resources/list')).result
  const listed = resources.find(r => r.uri === STUDY.url)
  assert.ok(listed, 'not in resources/list')
  assert.equal(listed.title, `Study: ${STUDY.title}`)
  assert.equal(resources.filter(r => r.title.startsWith('Study: ')).length, 9 + 1 + 4)

  const read = (await rpc('resources/read', { uri: STUDY.url })).result
  assert.match(read.contents[0].text, /^# Coach Transfer Matrix for Group Arrivals 2027\n/)

  const { results } = (await search({ query: 'coach transfer matrix', market: 'en' })).structuredContent
  assert.equal(results[0].url, STUDY.url)
  assert.equal(results[0].type, 'study')
})

test('a post without the tag is not served as a study resource', async (t) => {
  serve(t)
  const plain = 'https://easygroupflights.com/blog/group-flight-name-deadline/'
  assert.equal((await rpc('resources/read', { uri: plain })).error.code, -32602)
  const study = 'https://grupoweloty.pl/blog/loty-grupowe-polska-2025-dane/'
  assert.match((await rpc('resources/read', { uri: study })).result.contents[0].text, /EGF Data Desk/)
})

test('limit defaults to 5 and is held to 1-10', async (t) => {
  serve(t)
  assert.equal((await search({ query: 'group flights' })).structuredContent.results.length, 5)
  assert.equal((await search({ query: 'group flights', limit: 10 })).structuredContent.results.length, 10)
  assert.equal((await search({ query: 'group flights', limit: 1 })).structuredContent.results.length, 1)
  for (const limit of [0, 11, 2.5, 'many']) {
    const result = await search({ query: 'group flights', limit })
    assert.equal(result.isError, true, String(limit))
    assert.match(result.content[0].text, /limit must be a whole number from 1 to 10/)
  }
})

test('a missing, one-letter or overlong query is a fixable error', async (t) => {
  serve(t)
  for (const args of [{}, { query: 'a' }, { query: '  b  ' }, { query: 42 }, { query: 'x'.repeat(201) }]) {
    const result = await search(args)
    assert.equal(result.isError, true, JSON.stringify(args))
    assert.match(result.content[0].text, /query must be 2 to 200 characters/)
  }
})

test('a query that matches nothing is an empty list pointing at the site, not an error', async (t) => {
  serve(t)
  for (const [market, site] of [['en', 'https://easygroupflights.com'], ['pl', 'https://grupoweloty.pl'], ['at', 'https://gruppenfluege.at']]) {
    const result = await search({ query: 'zzzz qqqq', market })
    assert.ok(!result.isError)
    assert.deepEqual(result.structuredContent, { market, query: 'zzzz qqqq', results: [] })
    assert.equal(result.content[0].text.split('\n').length, 1)
    assert.ok(result.content[0].text.endsWith(site), result.content[0].text)
  }
})

test('the blog down still answers with guides; the guides down still answer with the blog', async (t) => {
  serve(t, { fail: ['ghost'] })
  const guides = (await search({ query: 'deposit', market: 'en' })).structuredContent.results
  assert.ok(guides.length >= 1)
  assert.ok(guides.every(r => r.type === 'guide'))

  serve(t, { fail: ['resources', 'sitemap'] })
  const posts = (await search({ query: 'deposit', market: 'en' })).structuredContent.results
  assert.ok(posts.length >= 1)
  assert.ok(posts.every(r => r.url.startsWith('https://easygroupflights.com/blog/')))
})

test('a fetch that throws costs only its own source', async (t) => {
  serve(t)
  const served = globalThis.fetch
  globalThis.fetch = async input => String(input).includes('/ghost/') ? Promise.reject(new Error('timeout')) : served(input)
  const docs = await loadLibrary(env, 'en')
  assert.equal(docs.length, 17)
  assert.ok(docs.every(d => d.type === 'guide'))
})

test('without a Ghost key there are no blog documents and no blog request', async (t) => {
  const asked = serve(t)
  const docs = await loadLibrary({ GROUP_MIN_PASSENGERS: '10' }, 'en')
  assert.equal(docs.length, 17)
  assert.ok(!asked.some(u => u.includes('/ghost/')))
})

test('posts are read page by page until Ghost says there is no next page', async (t) => {
  const asked = serve(t, { pageSize: 50 })
  const docs = await loadLibrary(env, 'en')
  assert.equal(docs.filter(d => d.type !== 'guide').length, GHOST.en.posts.length)
  const pages = asked.filter(u => u.includes('/ghost/')).map(u => new URL(u).searchParams.get('page'))
  assert.deepEqual(pages, ['1', '2'])
  // The oldest posts live on page 2 only.
  const { results } = (await search({ query: 'how to book group flights', market: 'en', limit: 10 })).structuredContent
  assert.ok(results.some(r => r.url === 'https://easygroupflights.com/blog/how-to-book-group-flights/'))
})

test('excerpts stay within 300 characters and every url is https on the market\'s own domains', async (t) => {
  const long = { ...STUDY, slug: 'long-one', url: 'https://easygroupflights.com/blog/long-one/', tags: [], custom_excerpt: `Deposit ${'word '.repeat(100)}end` }
  const stray = { ...STUDY, slug: 'stray', title: 'Deposit rules elsewhere', url: 'https://example.com/blog/stray/' }
  const plain = { ...STUDY, slug: 'insecure', title: 'Deposit rules insecure', url: 'http://easygroupflights.com/blog/insecure/' }
  serve(t, { posts: { en: [long, stray, plain, ...GHOST.en.posts] } })
  for (const market of ['en', 'pl', 'at']) {
    for (const query of ['deposit', 'group flights', 'zaliczki', 'Gruppenflüge', 'name']) {
      for (const r of (await search({ query, market, limit: 10 })).structuredContent.results) {
        assert.ok(r.excerpt.length <= 300, r.url)
        assert.ok(ALLOWED[market].some(prefix => r.url.startsWith(prefix)), `${market}: ${r.url}`)
      }
    }
  }
  const { results } = (await search({ query: 'deposit', market: 'en', limit: 10 })).structuredContent
  const cut = results.find(r => r.url.endsWith('/long-one/'))
  assert.ok(cut, 'the long excerpt was not found')
  assert.ok(cut.excerpt.endsWith('…') && cut.excerpt.length <= 300)
  assert.ok(!results.some(r => /stray|insecure/.test(r.url)))
})

test('clip cuts on a word boundary and leaves short text alone', () => {
  assert.equal(clip('short text'), 'short text')
  const cut = clip(`${'abcd '.repeat(80)}`)
  assert.ok(cut.length <= 300)
  assert.match(cut, /abcd…$/)
})

test('headings are the h2 and h3 text, tags stripped and entities decoded', () => {
  assert.deepEqual(
    htmlHeadings('<h1>No</h1><h2 id="a">Fares &amp; fees</h2><p>x</p><h3>Names <em>later</em>&nbsp;&quot;ok&quot; &#39;yes&#39; &lt;3&gt;</h3><h4>No</h4>'),
    ['Fares & fees', 'Names later "ok" \'yes\' <3>'],
  )
})

test('stemming lets the forms of a word meet', () => {
  const same = (lang, ...words) => assert.equal(new Set(words.map(w => stem(w, lang))).size, 1, words.join('/'))
  same('en', 'changes', 'change')
  same('en', 'names', 'name')
  same('en', 'ticketing', 'ticketed', 'ticket', 'tickets')
  same('en', 'deposits', 'deposit')
  same('en', 'studies', 'study')
  same('pl', 'nazwiska', 'nazwisk', 'nazwiskami')
  same('pl', 'zaliczka', 'zaliczki', 'zaliczek')
  same('de', 'anzahlungen', 'anzahlung')
  same('de', 'gruppenfluge', 'gruppenflug')
  assert.equal(stem('business', 'en'), 'business')
  assert.deepEqual(tokens('Płatności i ZALICZKI — Gruppenflüge, Straße', 'pl'), ['platnosc', 'zaliczk', 'gruppenflug', 'strass'])
})
