/**
 * Every PHP file must exit quietly when requested directly, outside WordPress,
 * instead of failing on an undefined WordPress function.
 */

const { test, expect } = require( '@playwright/test' );
const { loginAndGetNonce, authenticatedRest } = require( './helpers' );

const PHP_FILES = [
	'soli-featured-image-plugin.php',
	'updater.php',
	'blocks/block.php',
	'blocks/settings.php',
	'blocks/featured-image/index.php',
];

test.describe( 'Direct access to PHP files', () => {
	let pluginFolder;

	test.beforeAll( async ( { browser } ) => {
		// wp-env names the folder after the checkout, so read it from WordPress.
		const page = await browser.newPage();
		const nonce = await loginAndGetNonce( page );
		const { body } = await authenticatedRest( page, nonce, { route: '/wp/v2/plugins' } );
		const plugin = body.find( ( item ) =>
			item.plugin.endsWith( '/soli-featured-image-plugin' )
		);
		pluginFolder = plugin.plugin.split( '/' )[ 0 ];
		await page.close();
	} );

	for ( const file of PHP_FILES ) {
		test( `${ file } does not error`, async ( { request } ) => {
			const response = await request.get(
				`/wp-content/plugins/${ pluginFolder }/${ file }`
			);
			const text = await response.text();

			expect( response.status() ).not.toBe( 500 );
			expect( text ).not.toMatch( /Fatal error|Parse error|Warning:|Notice:/i );
		} );
	}
} );
