/**
 * Shared helpers for the Soli Featured Image e2e tests.
 *
 * The wp-env test environment uses plain permalinks, so REST requests are made
 * through the `?rest_route=` fallback instead of `/wp-json/`.
 */

const { expect } = require( '@playwright/test' );

const ADMIN_USER = 'admin';
const ADMIN_PASSWORD = 'password';

/**
 * Fragments of paths that identify this plugin's own PHP files.
 *
 * Used to scope the softer PHP diagnostics (warnings, notices, deprecations) to
 * code this repository owns, so that unrelated WordPress core or theme noise
 * cannot turn CI red. `blocks/featured-image` covers the block's
 * `render_callback` in `blocks/featured-image/index.php`.
 */
const PLUGIN_PHP_FILES =
	'soli-featured-image-plugin\\.php|blocks/(?:block|settings)\\.php|blocks/featured-image';

/** Diagnostics that are never acceptable, wherever they come from. */
const FATAL_ERROR_PATTERN = /Fatal error|Parse error/i;

/** Softer diagnostics, but only when they point at this plugin's files. */
const PLUGIN_DIAGNOSTIC_PATTERN = new RegExp(
	'(Warning|Notice|Deprecated):[^\\n]*(' + PLUGIN_PHP_FILES + ')',
	'i'
);

/**
 * Reads the body text of the current page twice, for the two assertions below.
 *
 * Both reads use `textContent`, NOT `innerText`. `innerText` reflects
 * *rendered* text, so it silently omits anything inside an element that is
 * hidden — a container that ships `display: none` until JavaScript reveals it,
 * a collapsed panel, an inactive tab. A PHP diagnostic emitted inside such a
 * container is then invisible to the assertion, which passes vacuously. That is
 * not hypothetical: measured in `wp-soli-ticket-scanner-plugin`, whose template
 * ships `#pin-screen` and `#scanner-screen` hidden, one injected error produced
 * 3 failures via `textContent` and only 2 via `innerText`. Do not "optimise"
 * this back to `innerText`.
 *
 * The two reads differ only in whether script/style sources are included, and
 * that difference is deliberate in both directions:
 *
 * - `markup` (a body clone with `script, style, template, noscript` removed)
 *   feeds `PLUGIN_DIAGNOSTIC_PATTERN`. That pattern matches *within a line*
 *   (`[^\n]*`), and wp-admin prints large single-line JSON blobs into inline
 *   scripts, so a string containing `Warning:` near a plugin path could match
 *   script text and turn CI red for nothing. The path-scoped pattern must NOT
 *   see script text. Scoping the read is the right fix; loosening the pattern
 *   to tolerate script noise would blunt the diagnostic itself.
 *
 * - `full` (the live body, scripts included) feeds `FATAL_ERROR_PATTERN`. That
 *   pattern must see script text: a fatal thrown while an inline script is
 *   being printed lands inside that `<script>` node, and a stripped clone would
 *   lose it. `Fatal error` / `Parse error` are also far less likely than
 *   `Warning:` to appear in legitimate script source.
 *
 * @param {import('@playwright/test').Page} page
 * @return {Promise<{full: string, markup: string}>} Full body text, and body
 *                                                   text with script/style
 *                                                   sources removed.
 */
function readBodyText( page ) {
	return page.evaluate( () => {
		const clone = document.body.cloneNode( true );
		clone
			.querySelectorAll( 'script, style, template, noscript' )
			.forEach( ( node ) => node.remove() );

		return {
			full: document.body.textContent || '',
			markup: clone.textContent || '',
		};
	} );
}

/**
 * Asserts that the currently loaded page contains no PHP diagnostics.
 *
 * `WP_DEBUG` and `WP_DEBUG_DISPLAY` are enabled for the wp-env `tests`
 * environment (see `.wp-env.json`), so PHP diagnostics are printed into the
 * rendered document. Anything PHP emits before `<html>` or inside `<head>` is
 * relocated into the body by the HTML parser, so reading the body text catches
 * diagnostics from any point in the request.
 *
 * See `readBodyText()` for why this reads `textContent` and not `innerText`,
 * and why the two assertions read different bodies.
 *
 * @param {import('@playwright/test').Page} page
 */
async function expectNoPhpDiagnostics( page ) {
	const url = page.url();
	const { full, markup } = await readBodyText( page );

	expect( full, `PHP fatal/parse error rendered by ${ url }` ).not.toMatch(
		FATAL_ERROR_PATTERN
	);
	expect(
		markup,
		`PHP warning/notice/deprecation from this plugin rendered by ${ url }`
	).not.toMatch( PLUGIN_DIAGNOSTIC_PATTERN );
}

/**
 * Builds a REST URL that works with plain permalinks.
 *
 * @param {string} route REST route, e.g. `/soli_featured_image/v1/options`.
 * @return {string} Relative URL.
 */
function restUrl( route ) {
	return '/?rest_route=' + encodeURIComponent( route );
}

/**
 * Logs in as the wp-env administrator.
 *
 * @param {import('@playwright/test').Page} page
 */
async function loginAsAdmin( page ) {
	await page.goto( '/wp-login.php' );
	await page.fill( '#user_login', ADMIN_USER );
	await page.fill( '#user_pass', ADMIN_PASSWORD );
	await page.click( '#wp-submit' );
	await page.waitForURL( /wp-admin/ );
}

/**
 * Logs in and returns a REST nonce for cookie authenticated requests.
 *
 * WordPress only accepts cookie authentication for the REST API when a valid
 * `wp_rest` nonce is supplied, so the nonce is read from the admin page that
 * WordPress prints it on.
 *
 * @param {import('@playwright/test').Page} page
 * @return {Promise<string>} The `wp_rest` nonce.
 */
async function loginAndGetNonce( page ) {
	await loginAsAdmin( page );

	// post-new.php reliably enqueues wp-api-fetch / wp-api-request, which is
	// what prints `wpApiSettings` (including the nonce) into the page.
	await page.goto( '/wp-admin/post-new.php?post_type=page' );
	await page.waitForFunction(
		() => !! ( window.wpApiSettings && window.wpApiSettings.nonce )
	);

	return page.evaluate( () => window.wpApiSettings.nonce );
}

/**
 * Performs an authenticated REST request from inside the logged-in browser
 * context.
 *
 * @param {import('@playwright/test').Page} page
 * @param {string}                          nonce
 * @param {Object}                          options
 * @param {string}                          options.route  REST route.
 * @param {string}                          [options.method] HTTP method.
 * @param {*}                               [options.body]   JSON body.
 * @return {Promise<{status: number, body: *}>} Status code and parsed body.
 */
async function authenticatedRest( page, nonce, { route, method = 'GET', body } ) {
	return page.evaluate(
		async ( { url, method: httpMethod, nonce: restNonce, body: payload } ) => {
			const response = await fetch( url, {
				method: httpMethod,
				headers: {
					'Content-Type': 'application/json',
					'X-WP-Nonce': restNonce,
				},
				credentials: 'same-origin',
				body:
					payload === undefined
						? undefined
						: JSON.stringify( payload ),
			} );

			let parsed = null;
			try {
				parsed = await response.json();
			} catch {
				parsed = null;
			}

			return { status: response.status, body: parsed };
		},
		{ url: restUrl( route ), method, nonce, body }
	);
}

/**
 * Creates a category and returns its id and name.
 *
 * @param {import('@playwright/test').Page} page
 * @param {string}                          nonce
 * @param {string}                          name  Category name.
 * @return {Promise<{id: number, name: string}>} The created category.
 */
/**
 * Only categories under the parent category with slug 'orkesten' count as
 * orchestras, so test categories must live under it. Creates the parent on
 * first use and returns its term id.
 */
async function ensureOrkestenParent( page, nonce ) {
	const { status, body } = await authenticatedRest( page, nonce, {
		route: '/wp/v2/categories',
		method: 'POST',
		body: { name: 'Orkesten', slug: 'orkesten' },
	} );

	if ( status === 201 ) {
		return body.id;
	}
	if ( body && body.code === 'term_exists' && body.data && body.data.term_id ) {
		return body.data.term_id;
	}
	throw new Error(
		`Could not ensure 'orkesten' parent category: ${ status } ${ JSON.stringify( body ) }`
	);
}

/**
 * Negative-test helper: a category OUTSIDE the orkesten parent. `meta` is sent
 * along to core's terms endpoint, to prove the plugin's term meta cannot be
 * written that way.
 */
async function createTopLevelCategory( page, nonce, name, meta = undefined ) {
	const { status, body } = await authenticatedRest( page, nonce, {
		route: '/wp/v2/categories',
		method: 'POST',
		body: meta ? { name, meta } : { name },
	} );

	if ( status !== 201 ) {
		throw new Error(
			`Could not create top-level category "${ name }": ${ status } ${ JSON.stringify( body ) }`
		);
	}

	return { id: body.id, name: body.name };
}

async function createCategory( page, nonce, name ) {
	const parent = await ensureOrkestenParent( page, nonce );
	const { status, body } = await authenticatedRest( page, nonce, {
		route: '/wp/v2/categories',
		method: 'POST',
		body: { name, parent },
	} );

	if ( status !== 201 ) {
		throw new Error(
			`Could not create category "${ name }": ${ status } ${ JSON.stringify(
				body
			) }`
		);
	}

	return { id: body.id, name: body.name };
}

/** A 1x1 transparent PNG. */
const PNG_BASE64 =
	'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

/**
 * Uploads a media library attachment and returns its id. Defaults to an image;
 * pass a text file to get an attachment that is not an image.
 */
async function createAttachment(
	page,
	nonce,
	{ filename = `pixel-${ Date.now() }.png`, mime = 'image/png', base64 = PNG_BASE64 } = {}
) {
	const { status, body } = await page.evaluate(
		async ( { url, restNonce, name, type, data } ) => {
			const bytes = Uint8Array.from( atob( data ), ( c ) => c.charCodeAt( 0 ) );
			const response = await fetch( url, {
				method: 'POST',
				headers: {
					'Content-Type': type,
					'Content-Disposition': `attachment; filename="${ name }"`,
					'X-WP-Nonce': restNonce,
				},
				credentials: 'same-origin',
				body: bytes,
			} );
			return { status: response.status, body: await response.json() };
		},
		{ url: restUrl( '/wp/v2/media' ), restNonce: nonce, name: filename, type: mime, data: base64 }
	);

	if ( status !== 201 ) {
		throw new Error( `Could not upload "${ filename }": ${ status } ${ JSON.stringify( body ) }` );
	}

	return body.id;
}

module.exports = {
	createAttachment,
	ADMIN_USER,
	ADMIN_PASSWORD,
	PLUGIN_PHP_FILES,
	FATAL_ERROR_PATTERN,
	PLUGIN_DIAGNOSTIC_PATTERN,
	restUrl,
	loginAsAdmin,
	loginAndGetNonce,
	authenticatedRest,
	createCategory,
	createTopLevelCategory,
	ensureOrkestenParent,
	expectNoPhpDiagnostics,
};
