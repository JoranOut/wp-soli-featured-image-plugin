/**
 * Tests for the category based featured image REST API
 * (`soli_featured_image/v1/category-images` and
 * `soli_featured_image/v1/all-categories`).
 */

const { test, expect } = require( '@playwright/test' );
const {
	restUrl,
	loginAndGetNonce,
	authenticatedRest,
	createCategory,
	createTopLevelCategory,
	createAttachment,
	ensureOrkestenParent,
} = require( './helpers' );

const CATEGORY_IMAGES_ROUTE = '/soli_featured_image/v1/category-images';
const ALL_CATEGORIES_ROUTE = '/soli_featured_image/v1/all-categories';

test.describe( 'Category images REST API', () => {
	test( 'exposes enabled category images publicly', async ( { request } ) => {
		const response = await request.get( restUrl( CATEGORY_IMAGES_ROUTE ) );

		expect( response.status() ).toBe( 200 );
		expect( Array.isArray( await response.json() ) ).toBe( true );
	} );

	test( 'rejects unauthenticated writes', async ( { request } ) => {
		const response = await request.post( restUrl( CATEGORY_IMAGES_ROUTE ), {
			data: [ { category_id: 1, enabled: true } ],
		} );

		expect( response.status() ).toBe( 401 );
	} );

	test( 'keeps the full category list behind a capability check', async ( {
		request,
	} ) => {
		const response = await request.get( restUrl( ALL_CATEGORIES_ROUTE ) );

		expect( response.status() ).toBe( 401 );
	} );

	test( 'lists every category with its enabled state for an editor', async ( {
		page,
	} ) => {
		const nonce = await loginAndGetNonce( page );
		const category = await createCategory( page, nonce, 'Listed ' + Date.now() );

		const { status, body } = await authenticatedRest( page, nonce, {
			route: ALL_CATEGORIES_ROUTE,
		} );

		expect( status ).toBe( 200 );

		const entry = body.find( ( item ) => item.category_id === category.id );
		expect( entry ).toBeDefined();
		expect( entry.name ).toBe( category.name );
		expect( entry.enabled ).toBe( false );
		expect( entry.image_id ).toBe( 0 );
	} );

	test( 'stores the image per category and publishes only enabled ones', async ( {
		page,
		request,
	} ) => {
		const nonce = await loginAndGetNonce( page );
		const enabled = await createCategory( page, nonce, 'Enabled ' + Date.now() );
		const disabled = await createCategory( page, nonce, 'Disabled ' + Date.now() );
		const enabledImage = await createAttachment( page, nonce );
		const disabledImage = await createAttachment( page, nonce );

		const update = await authenticatedRest( page, nonce, {
			route: CATEGORY_IMAGES_ROUTE,
			method: 'POST',
			body: [
				{ category_id: enabled.id, enabled: true, image_id: enabledImage },
				{ category_id: disabled.id, enabled: false, image_id: disabledImage },
			],
		} );

		expect( update.status ).toBe( 200 );

		const updatedEnabled = update.body.find(
			( item ) => item.category_id === enabled.id
		);
		const updatedDisabled = update.body.find(
			( item ) => item.category_id === disabled.id
		);
		expect( updatedEnabled ).toMatchObject( {
			enabled: true,
			image_id: enabledImage,
		} );
		expect( updatedDisabled ).toMatchObject( {
			enabled: false,
			image_id: disabledImage,
		} );

		// The public endpoint only exposes the categories that were enabled.
		const response = await request.get( restUrl( CATEGORY_IMAGES_ROUTE ) );
		expect( response.status() ).toBe( 200 );

		const published = await response.json();
		expect(
			published.find( ( item ) => item.category_id === enabled.id )
		).toMatchObject( { name: enabled.name, image_id: enabledImage } );
		expect(
			published.find( ( item ) => item.category_id === disabled.id )
		).toBeUndefined();
	} );

	test( 'accepts an image id sent as a numeric string', async ( { page } ) => {
		const nonce = await loginAndGetNonce( page );
		const category = await createCategory( page, nonce, 'String id ' + Date.now() );
		const image = await createAttachment( page, nonce );

		const update = await authenticatedRest( page, nonce, {
			route: CATEGORY_IMAGES_ROUTE,
			method: 'POST',
			body: [ { category_id: category.id, enabled: true, image_id: String( image ) } ],
		} );

		expect( update.status ).toBe( 200 );
		expect(
			update.body.find( ( item ) => item.category_id === category.id ).image_id
		).toBe( image );
	} );

	test( 'clears the image with an empty or zero id', async ( { page } ) => {
		const nonce = await loginAndGetNonce( page );
		const category = await createCategory( page, nonce, 'Cleared ' + Date.now() );
		const image = await createAttachment( page, nonce );

		for ( const cleared of [ 0, '' ] ) {
			await authenticatedRest( page, nonce, {
				route: CATEGORY_IMAGES_ROUTE,
				method: 'POST',
				body: [ { category_id: category.id, image_id: image } ],
			} );
			const update = await authenticatedRest( page, nonce, {
				route: CATEGORY_IMAGES_ROUTE,
				method: 'POST',
				body: [ { category_id: category.id, image_id: cleared } ],
			} );

			expect( update.status ).toBe( 200 );
			expect(
				update.body.find( ( item ) => item.category_id === category.id ).image_id
			).toBe( 0 );
		}
	} );

	test( 'refuses an image id that is not an image attachment', async ( { page } ) => {
		const nonce = await loginAndGetNonce( page );
		const category = await createCategory( page, nonce, 'Refused ' + Date.now() );
		const image = await createAttachment( page, nonce );
		const textFile = await createAttachment( page, nonce, {
			filename: `notes-${ Date.now() }.txt`,
			mime: 'text/plain',
			base64: btoa( 'not an image' ),
		} );
		const post = await authenticatedRest( page, nonce, {
			route: '/wp/v2/posts',
			method: 'POST',
			body: { title: 'Not an attachment', status: 'draft' },
		} );

		await authenticatedRest( page, nonce, {
			route: CATEGORY_IMAGES_ROUTE,
			method: 'POST',
			body: [ { category_id: category.id, enabled: true, image_id: image } ],
		} );

		for ( const imageId of [ textFile, 999999, post.body.id, '-12abc', -5 ] ) {
			const update = await authenticatedRest( page, nonce, {
				route: CATEGORY_IMAGES_ROUTE,
				method: 'POST',
				body: [ { category_id: category.id, enabled: false, image_id: imageId } ],
			} );

			expect( update.status, `image_id ${ imageId }` ).toBe( 400 );
			expect( update.body.code ).toBe( 'invalid_image_id' );
		}

		// Nothing from the refused requests was stored, not even `enabled`.
		const all = await authenticatedRest( page, nonce, { route: ALL_CATEGORIES_ROUTE } );
		expect( all.body.find( ( item ) => item.category_id === category.id ) ).toMatchObject( {
			enabled: true,
			image_id: image,
		} );
	} );

	test( 'keeps saving when a stored image was deleted from the media library', async ( {
		page,
	} ) => {
		const nonce = await loginAndGetNonce( page );
		const category = await createCategory( page, nonce, 'Deleted image ' + Date.now() );
		const image = await createAttachment( page, nonce );

		await authenticatedRest( page, nonce, {
			route: CATEGORY_IMAGES_ROUTE,
			method: 'POST',
			body: [ { category_id: category.id, enabled: false, image_id: image } ],
		} );
		const deleted = await authenticatedRest( page, nonce, {
			route: `/wp/v2/media/${ image }`,
			method: 'DELETE',
			body: { force: true },
		} );
		expect( deleted.status ).toBe( 200 );

		// The settings modal resends the stored id along with the change.
		const update = await authenticatedRest( page, nonce, {
			route: CATEGORY_IMAGES_ROUTE,
			method: 'POST',
			body: [ { category_id: category.id, enabled: true, image_id: image } ],
		} );

		expect( update.status ).toBe( 200 );
		expect(
			update.body.find( ( item ) => item.category_id === category.id ).enabled
		).toBe( true );
	} );

	test( 'never lists or saves a category outside the orkesten parent', async ( {
		page,
		request,
	} ) => {
		const nonce = await loginAndGetNonce( page );
		const outsider = await createTopLevelCategory(
			page,
			nonce,
			'Nieuws ' + Date.now()
		);

		// Not offered in the settings modal.
		const all = await authenticatedRest( page, nonce, {
			route: ALL_CATEGORIES_ROUTE,
		} );
		expect( all.status ).toBe( 200 );
		expect(
			all.body.find( ( item ) => item.category_id === outsider.id )
		).toBeUndefined();

		// A save attempt is silently skipped, not stored.
		const update = await authenticatedRest( page, nonce, {
			route: CATEGORY_IMAGES_ROUTE,
			method: 'POST',
			body: [ { category_id: outsider.id, enabled: true, image_id: 0 } ],
		} );
		expect( update.status ).toBe( 200 );
		expect(
			update.body.find( ( item ) => item.category_id === outsider.id )
		).toBeUndefined();

		// Not exposed publicly either.
		const response = await request.get( restUrl( CATEGORY_IMAGES_ROUTE ) );
		expect( response.status() ).toBe( 200 );
		const published = await response.json();
		expect(
			published.find( ( item ) => item.category_id === outsider.id )
		).toBeUndefined();
	} );

	test( 'core\'s categories endpoint cannot write the plugin\'s term meta', async ( {
		page,
	} ) => {
		const nonce = await loginAndGetNonce( page );
		const image = await createAttachment( page, nonce );
		const meta = { soli_featured_image_enabled: true, soli_featured_image_id: image };

		// On create and on update, outside the orkesten parent.
		const outsider = await createTopLevelCategory(
			page,
			nonce,
			'Core write ' + Date.now(),
			meta
		);
		await authenticatedRest( page, nonce, {
			route: `/wp/v2/categories/${ outsider.id }`,
			method: 'POST',
			body: { meta },
		} );

		// Moving it under the parent makes it readable through the plugin's
		// endpoint, which shows that nothing was stored.
		const moved = await authenticatedRest( page, nonce, {
			route: `/wp/v2/categories/${ outsider.id }`,
			method: 'POST',
			body: { parent: await ensureOrkestenParent( page, nonce ) },
		} );
		expect( moved.status ).toBe( 200 );

		const all = await authenticatedRest( page, nonce, { route: ALL_CATEGORIES_ROUTE } );
		expect( all.body.find( ( item ) => item.category_id === outsider.id ) ).toMatchObject( {
			enabled: false,
			image_id: 0,
		} );
	} );

	test( 'rejects items without a category id', async ( { page } ) => {
		const nonce = await loginAndGetNonce( page );

		const update = await authenticatedRest( page, nonce, {
			route: CATEGORY_IMAGES_ROUTE,
			method: 'POST',
			body: [ { enabled: true, image_id: 1 } ],
		} );

		expect( update.status ).toBe( 400 );
		expect( update.body.code ).toBe( 'invalid_data' );
	} );

	test( 'rejects a payload that is not a list', async ( { page } ) => {
		const nonce = await loginAndGetNonce( page );

		const update = await authenticatedRest( page, nonce, {
			route: CATEGORY_IMAGES_ROUTE,
			method: 'POST',
			body: 'not-an-array',
		} );

		expect( update.status ).toBe( 400 );
		expect( update.body.code ).toBe( 'invalid_data' );
	} );

	test( 'silently skips unknown categories', async ( { page } ) => {
		const nonce = await loginAndGetNonce( page );

		const update = await authenticatedRest( page, nonce, {
			route: CATEGORY_IMAGES_ROUTE,
			method: 'POST',
			body: [ { category_id: 999999, enabled: true, image_id: 0 } ],
		} );

		expect( update.status ).toBe( 200 );
		expect(
			update.body.find( ( item ) => item.category_id === 999999 )
		).toBeUndefined();
	} );
} );

test.describe( 'Category taxonomy registration', () => {
	test( 'registers the category taxonomy for pages', async ( { page } ) => {
		const nonce = await loginAndGetNonce( page );

		const { status, body } = await authenticatedRest( page, nonce, {
			route: '/wp/v2/taxonomies/category',
		} );

		expect( status ).toBe( 200 );
		expect( body.types ).toContain( 'post' );
		expect( body.types ).toContain( 'page' );
	} );
} );
