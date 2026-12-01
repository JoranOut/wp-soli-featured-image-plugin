<?php

/**
 * Register category taxonomy for page and soli_event post types,
 * register term metas, and REST API endpoints for category-image mapping.
 */

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

add_action( 'init', 'soli_featured_image_register_category_for_post_types' );
function soli_featured_image_register_category_for_post_types() {
	register_taxonomy_for_object_type( 'category', 'page' );
	register_taxonomy_for_object_type( 'category', 'soli_event' );
}

add_action( 'init', 'soli_featured_image_register_term_meta' );
/**
 * The metas stay out of core's REST API: the editor writes them only through
 * this plugin's own endpoint, which applies the orchestra and image checks.
 */
function soli_featured_image_register_term_meta() {
	register_term_meta( 'category', 'soli_featured_image_id', array(
		'type'              => 'integer',
		'single'            => true,
		'default'           => 0,
		'show_in_rest'      => false,
		'sanitize_callback' => 'soli_featured_image_sanitize_image_id',
		'auth_callback'     => 'soli_featured_image_can_edit_term_meta',
	) );

	register_term_meta( 'category', 'soli_featured_image_enabled', array(
		'type'              => 'boolean',
		'single'            => true,
		'default'           => false,
		'show_in_rest'      => false,
		'sanitize_callback' => 'rest_sanitize_boolean',
		'auth_callback'     => 'soli_featured_image_can_edit_term_meta',
	) );
}

function soli_featured_image_can_edit_term_meta( $allowed, $meta_key, $term_id, $user_id ) {
	return user_can( $user_id, 'manage_categories' )
		&& in_array( (int) $term_id, soli_featured_image_orkesten_category_ids(), true );
}

function soli_featured_image_is_id_value( $value ) {
	return is_int( $value ) || ( is_string( $value ) && ctype_digit( $value ) );
}

/**
 * Empty, zero or null clears the image. Anything else must be the id of an
 * existing image attachment.
 */
function soli_featured_image_is_valid_image_id( $value ) {
	if ( null === $value || '' === $value || 0 === $value || '0' === $value ) {
		return true;
	}
	if ( ! soli_featured_image_is_id_value( $value ) ) {
		return false;
	}
	$post = get_post( (int) $value );
	return $post && 'attachment' === $post->post_type && wp_attachment_is_image( $post );
}

/**
 * The settings modal resends every category on save. An image deleted from the
 * media library after it was chosen must not block saving the other categories.
 */
function soli_featured_image_is_stored_image_id( $category_id, $value ) {
	if ( ! soli_featured_image_is_id_value( $value ) ) {
		return false;
	}
	return (int) $value === (int) get_term_meta( absint( $category_id ), 'soli_featured_image_id', true );
}

function soli_featured_image_sanitize_image_id( $value ) {
	return soli_featured_image_is_valid_image_id( $value ) ? absint( $value ) : 0;
}

add_action( 'rest_api_init', 'soli_featured_image_register_endpoints' );
function soli_featured_image_register_endpoints() {
	// GET enabled categories with their image IDs (for the block editor)
	register_rest_route( 'soli_featured_image/v1', '/category-images', array(
		array(
			'methods'             => 'GET',
			'permission_callback' => '__return_true',
			'callback'            => 'soli_featured_image_get_category_images',
		),
		array(
			'methods'             => 'POST',
			'permission_callback' => function () {
				return current_user_can( 'manage_categories' );
			},
			'callback'            => 'soli_featured_image_save_category_images',
		),
	) );

	// GET all categories with enabled/image state (for the settings modal)
	register_rest_route( 'soli_featured_image/v1', '/all-categories', array(
		'methods'             => 'GET',
		'permission_callback' => function () {
			return current_user_can( 'edit_posts' );
		},
		'callback'            => 'soli_featured_image_get_all_categories',
	) );
}

/**
 * Orchestras are communicated through the category taxonomy, but only the
 * categories nested under the parent category with slug 'orkesten' count.
 * When that parent does not exist, no category qualifies at all.
 */
function soli_featured_image_orkesten_category_ids() {
	$parent = get_term_by( 'slug', 'orkesten', 'category' );
	if ( ! $parent || is_wp_error( $parent ) ) {
		return array();
	}
	$children = get_term_children( $parent->term_id, 'category' );
	if ( is_wp_error( $children ) ) {
		return array();
	}
	return array_map( 'intval', $children );
}

function soli_featured_image_get_category_images() {
	$orkesten_ids = soli_featured_image_orkesten_category_ids();
	if ( empty( $orkesten_ids ) ) {
		return rest_ensure_response( array() );
	}

	$categories = get_terms( array(
		'taxonomy'   => 'category',
		'hide_empty' => false,
		'include'    => $orkesten_ids,
		'meta_query' => array(
			array(
				'key'   => 'soli_featured_image_enabled',
				'value' => '1',
			),
		),
	) );

	if ( is_wp_error( $categories ) ) {
		return rest_ensure_response( array() );
	}

	$result = array();
	foreach ( $categories as $category ) {
		$result[] = array(
			'category_id' => $category->term_id,
			'name'        => $category->name,
			'image_id'    => (int) get_term_meta( $category->term_id, 'soli_featured_image_id', true ),
		);
	}

	return rest_ensure_response( $result );
}

function soli_featured_image_save_category_images( $request ) {
	$items = $request->get_json_params();

	if ( ! is_array( $items ) ) {
		return new WP_Error( 'invalid_data', 'Invalid data provided', array( 'status' => 400 ) );
	}

	// Validate everything before writing anything, so a bad item leaves no partial save.
	foreach ( $items as $item ) {
		if ( ! is_array( $item ) || ! isset( $item['category_id'] ) ) {
			return new WP_Error( 'invalid_data', 'Each item must have a category_id', array( 'status' => 400 ) );
		}
		if ( array_key_exists( 'image_id', $item ) && ! soli_featured_image_is_valid_image_id( $item['image_id'] )
			&& ! soli_featured_image_is_stored_image_id( $item['category_id'], $item['image_id'] ) ) {
			return new WP_Error(
				'invalid_image_id',
				sprintf( 'image_id %s is not an existing image attachment', wp_json_encode( $item['image_id'] ) ),
				array( 'status' => 400 )
			);
		}
	}

	$orkesten_ids = soli_featured_image_orkesten_category_ids();

	foreach ( $items as $item ) {
		$category_id = absint( $item['category_id'] );
		$term         = get_term( $category_id, 'category' );

		if ( ! $term || is_wp_error( $term ) || ! in_array( $category_id, $orkesten_ids, true ) ) {
			continue;
		}

		if ( isset( $item['enabled'] ) ) {
			update_term_meta( $category_id, 'soli_featured_image_enabled', rest_sanitize_boolean( $item['enabled'] ) );
		}

		if ( isset( $item['image_id'] ) && ! soli_featured_image_is_stored_image_id( $category_id, $item['image_id'] ) ) {
			update_term_meta( $category_id, 'soli_featured_image_id', absint( $item['image_id'] ) );
		}
	}

	// Return updated state of all categories
	return soli_featured_image_get_all_categories();
}

function soli_featured_image_get_all_categories() {
	$orkesten_ids = soli_featured_image_orkesten_category_ids();
	if ( empty( $orkesten_ids ) ) {
		return rest_ensure_response( array() );
	}

	$categories = get_terms( array(
		'taxonomy'   => 'category',
		'hide_empty' => false,
		'include'    => $orkesten_ids,
	) );

	if ( is_wp_error( $categories ) ) {
		return rest_ensure_response( array() );
	}

	$result = array();
	foreach ( $categories as $category ) {
		$result[] = array(
			'category_id' => $category->term_id,
			'name'        => $category->name,
			'enabled'     => (bool) get_term_meta( $category->term_id, 'soli_featured_image_enabled', true ),
			'image_id'    => (int) get_term_meta( $category->term_id, 'soli_featured_image_id', true ),
		);
	}

	return rest_ensure_response( $result );
}
