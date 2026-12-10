<?php
if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

/**
 * Enhances the CarnoTV archive (/carnotv/) with Aparat-style hover video previews,
 * publication date, view counts, duration badges, and prominent watch buttons.
 */
class VLT_CarnoTV {

	const NAMESPACE = 'karno/v1';

	/** @var bool */
	private static $assets_enqueued = false;

	/** @var bool */
	private static $detected_in_dom = false;

	public static function init() {
		add_action( 'rest_api_init', [ self::class, 'register_rest' ] );
		add_action( 'wp_enqueue_scripts', [ self::class, 'maybe_enqueue_assets' ] );
		add_filter( 'the_content', [ self::class, 'detect_archive_root' ], 99 );
		add_filter( 'elementor/widget/render_content', [ self::class, 'detect_archive_root' ], 99 );
		add_action( 'wp_footer', [ self::class, 'maybe_enqueue_footer_assets' ], 5 );
	}

	/**
	 * Register `karno_video_meta` REST field on `vlt_video` and batch `/karno/v1/videos-meta`.
	 */
	public static function register_rest() {
		register_rest_field(
			VLT_CPT::POST_TYPE,
			'karno_video_meta',
			[
				'get_callback' => function ( $object ) {
					$post_id = isset( $object['id'] ) ? (int) $object['id'] : 0;
					if ( ! $post_id ) {
						return null;
					}
					$map = self::build_meta_for_post_ids( [ $post_id ] );
					return $map['byId'][ $post_id ] ?? null;
				},
				'schema'       => [
					'description' => 'CarnoTV video preview, duration, view count, and Persian date metadata',
					'type'        => 'object',
					'context'     => [ 'view', 'edit' ],
				],
			]
		);

		register_rest_route(
			self::NAMESPACE,
			'/videos-meta',
			[
				'methods'             => 'GET',
				'permission_callback' => '__return_true',
				'callback'            => [ self::class, 'handle_videos_meta' ],
				'args'                => [
					'ids'   => [
						'type'              => 'string',
						'sanitize_callback' => 'sanitize_text_field',
						'default'           => '',
					],
					'slugs' => [
						'type'              => 'string',
						'sanitize_callback' => 'sanitize_text_field',
						'default'           => '',
					],
				],
			]
		);
	}

	/**
	 * Batch endpoint returning video URL, duration, view count, and publish dates
	 * for a set of `vlt_video` post IDs or slugs.
	 */
	public static function handle_videos_meta( WP_REST_Request $request ) {
		$raw_ids   = (string) $request->get_param( 'ids' );
		$raw_slugs = (string) $request->get_param( 'slugs' );

		$ids = array_values( array_unique( array_filter( array_map( 'absint', explode( ',', $raw_ids ) ) ) ) );
		$ids = array_slice( $ids, 0, 50 );

		$slugs = [];
		if ( '' !== $raw_slugs ) {
			foreach ( explode( ',', $raw_slugs ) as $raw_slug ) {
				$clean = sanitize_title( urldecode( trim( $raw_slug ) ) );
				if ( '' !== $clean ) {
					$slugs[] = $clean;
				}
			}
			$slugs = array_slice( array_values( array_unique( $slugs ) ), 0, 50 );
		}

		if ( $slugs ) {
			global $wpdb;
			$placeholders = implode( ',', array_fill( 0, count( $slugs ), '%s' ) );
			// phpcs:ignore WordPress.DB.PreparedSQL.InterpolatedNotPrepared
			$found_ids = $wpdb->get_col(
				$wpdb->prepare(
					"SELECT ID FROM {$wpdb->posts}
					 WHERE post_type = %s AND post_status = 'publish' AND post_name IN ($placeholders)",
					array_merge( [ VLT_CPT::POST_TYPE ], $slugs )
				)
			);
			foreach ( (array) $found_ids as $fid ) {
				$ids[] = (int) $fid;
			}
			$ids = array_slice( array_values( array_unique( array_filter( $ids ) ) ), 0, 50 );
		}

		$data = $ids ? self::build_meta_for_post_ids( $ids ) : [ 'byId' => [], 'bySlug' => [] ];

		$response = rest_ensure_response(
			[
				'success' => true,
				'byId'    => $data['byId'],
				'bySlug'  => $data['bySlug'],
			]
		);
		$response->header( 'Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0' );
		return $response;
	}

	/**
	 * Build metadata payload for a batch of published `vlt_video` post IDs.
	 *
	 * @param int[] $post_ids
	 * @return array{byId: array<int, array<string, mixed>>, bySlug: array<string, array<string, mixed>>}
	 */
	public static function build_meta_for_post_ids( array $post_ids ) {
		global $wpdb;

		$post_ids = array_values( array_unique( array_filter( array_map( 'absint', $post_ids ) ) ) );
		if ( ! $post_ids ) {
			return [ 'byId' => [], 'bySlug' => [] ];
		}

		$posts = get_posts( [
			'post_type'              => VLT_CPT::POST_TYPE,
			'post_status'            => 'publish',
			'post__in'               => $post_ids,
			'posts_per_page'         => count( $post_ids ),
			'orderby'                => 'post__in',
			'no_found_rows'          => true,
			'update_post_term_cache' => false,
		] );

		if ( ! $posts ) {
			return [ 'byId' => [], 'bySlug' => [] ];
		}

		$valid_ids = [];
		$key_by_post = [];
		$video_keys  = [];

		foreach ( $posts as $post ) {
			$pid         = (int) $post->ID;
			$valid_ids[] = $pid;
			$vkey        = sanitize_key( (string) get_post_meta( $pid, '_vlt_video_key', true ) );
			if ( ! $vkey && $post->post_name ) {
				$vkey = sanitize_key( $post->post_name );
			}
			if ( $vkey ) {
				$key_by_post[ $pid ] = $vkey;
				$video_keys[]        = $vkey;
			}
		}

		$video_keys = array_values( array_unique( $video_keys ) );
		$videos_by_key = [];
		$video_ids     = [];

		$p = $wpdb->prefix;

		if ( $video_keys ) {
			$key_placeholders = implode( ',', array_fill( 0, count( $video_keys ), '%s' ) );
			// phpcs:ignore WordPress.DB.PreparedSQL.InterpolatedNotPrepared
			$video_rows = $wpdb->get_results(
				$wpdb->prepare(
					"SELECT id, video_key, video_url, poster_url, duration_seconds
					 FROM {$p}vlt_videos
					 WHERE video_key IN ($key_placeholders)",
					$video_keys
				)
			);
			foreach ( (array) $video_rows as $vrow ) {
				$videos_by_key[ $vrow->video_key ] = $vrow;
				$video_ids[] = (int) $vrow->id;
			}
		}

		$video_ids = array_values( array_unique( array_filter( $video_ids ) ) );

		// Batch-query page views from vlt_page_visits.
		$page_views_map = [];
		if ( $valid_ids ) {
			$id_placeholders = implode( ',', array_fill( 0, count( $valid_ids ), '%d' ) );
			// phpcs:ignore WordPress.DB.PreparedSQL.InterpolatedNotPrepared
			$pv_rows = $wpdb->get_results(
				$wpdb->prepare(
					"SELECT page_id, COUNT(DISTINCT session_uuid) AS cnt
					 FROM {$p}vlt_page_visits
					 WHERE page_id IN ($id_placeholders) AND event_type = 'page_view'
					 GROUP BY page_id",
					$valid_ids
				)
			);
			foreach ( (array) $pv_rows as $pv ) {
				$page_views_map[ (int) $pv->page_id ] = (int) $pv->cnt;
			}
		}

		// Batch-query play sessions & summary views from VLT video tables.
		$play_sessions_map = [];
		$summary_views_map = [];
		if ( $video_ids ) {
			$vid_placeholders = implode( ',', array_fill( 0, count( $video_ids ), '%d' ) );

			// phpcs:ignore WordPress.DB.PreparedSQL.InterpolatedNotPrepared
			$play_rows = $wpdb->get_results(
				$wpdb->prepare(
					"SELECT video_id, COUNT(DISTINCT session_uuid) AS cnt
					 FROM {$p}vlt_video_events
					 WHERE video_id IN ($vid_placeholders) AND event_type = 'play'
					 GROUP BY video_id",
					$video_ids
				)
			);
			foreach ( (array) $play_rows as $pr ) {
				$play_sessions_map[ (int) $pr->video_id ] = (int) $pr->cnt;
			}

			// phpcs:ignore WordPress.DB.PreparedSQL.InterpolatedNotPrepared
			$sum_rows = $wpdb->get_results(
				$wpdb->prepare(
					"SELECT video_id,
					        COUNT(DISTINCT CASE WHEN lead_id IS NOT NULL THEN CONCAT('l', lead_id) ELSE visitor_uuid END) AS viewers,
					        COALESCE(SUM(sessions_count), 0) AS sessions
					 FROM {$p}vlt_video_user_summary
					 WHERE video_id IN ($vid_placeholders)
					 GROUP BY video_id",
					$video_ids
				)
			);
			foreach ( (array) $sum_rows as $sr ) {
				$summary_views_map[ (int) $sr->video_id ] = max( (int) $sr->viewers, (int) $sr->sessions );
			}
		}

		$now_gmt = time();
		$by_id   = [];
		$by_slug = [];

		foreach ( $posts as $post ) {
			$pid   = (int) $post->ID;
			$slug  = (string) $post->post_name;
			$vkey  = $key_by_post[ $pid ] ?? '';
			$video = ( $vkey && isset( $videos_by_key[ $vkey ] ) ) ? $videos_by_key[ $vkey ] : null;

			$video_url = $video && ! empty( $video->video_url )
				? (string) $video->video_url
				: (string) get_post_meta( $pid, '_vlt_meta_video_url', true );
			$poster_url = $video && ! empty( $video->poster_url )
				? (string) $video->poster_url
				: (string) get_post_meta( $pid, '_vlt_meta_poster_url', true );

			$duration_seconds = $video ? max( 0, (int) $video->duration_seconds ) : 0;

			$vid_id        = $video ? (int) $video->id : 0;
			$page_views    = $page_views_map[ $pid ] ?? 0;
			$play_sessions = $vid_id ? ( $play_sessions_map[ $vid_id ] ?? 0 ) : 0;
			$summary_views = $vid_id ? ( $summary_views_map[ $vid_id ] ?? 0 ) : 0;

			$views_count = max( $page_views, $play_sessions, $summary_views );
			$views_count = (int) apply_filters( 'karno_video_views_count', $views_count, $pid, $video );

			$post_ts_gmt = (int) get_post_time( 'U', true, $post );

			$item = [
				'id'                 => $pid,
				'slug'               => $slug,
				'video_url'          => $video_url ? esc_url_raw( $video_url ) : '',
				'poster_url'         => $poster_url ? esc_url_raw( $poster_url ) : '',
				'duration_seconds'   => $duration_seconds,
				'duration_formatted' => $duration_seconds > 0 ? self::format_duration( $duration_seconds ) : '',
				'views_count'        => $views_count,
				'views_formatted'    => self::format_views_aparat( $views_count ),
				'views_exact_fa'     => self::to_persian_digits( number_format( $views_count ) ),
				'published_at'       => get_post_time( 'c', false, $post ) ?: '',
				'published_relative' => self::format_relative_time_fa( $post_ts_gmt, $now_gmt ),
				'published_jalali'   => self::format_jalali_date( $post->post_date ),
			];

			$by_id[ $pid ] = $item;
			if ( '' !== $slug ) {
				$by_slug[ $slug ] = $item;
			}
		}

		return [ 'byId' => $by_id, 'bySlug' => $by_slug ];
	}

	// -------------------------------------------------------------------------
	// Asset enqueueing
	// -------------------------------------------------------------------------

	public static function maybe_enqueue_assets() {
		wp_register_style(
			'vlt-carnotv',
			VLT_PLUGIN_URL . 'assets/css/vlt-carnotv.css',
			[],
			VLT_VERSION
		);
		wp_register_script(
			'vlt-carnotv',
			VLT_PLUGIN_URL . 'assets/js/vlt-carnotv.js',
			[],
			VLT_VERSION,
			true
		);

		if ( self::should_enqueue_eagerly() ) {
			self::enqueue_carnotv_assets();
		}
	}

	/**
	 * Detect `#ka-videos-root` during content/Elementor rendering for pages with non-standard slugs.
	 *
	 * @param string $content
	 * @return string
	 */
	public static function detect_archive_root( $content ) {
		if ( is_string( $content ) && strpos( $content, 'ka-videos-root' ) !== false ) {
			self::$detected_in_dom = true;
		}
		return $content;
	}

	public static function maybe_enqueue_footer_assets() {
		if ( self::$detected_in_dom && ! self::$assets_enqueued ) {
			self::enqueue_carnotv_assets();
		}
	}

	private static function should_enqueue_eagerly() {
		if ( is_admin() ) {
			return false;
		}
		if ( is_page( 'carnotv' ) || is_page( 'carno-tv' ) ) {
			return true;
		}
		if ( is_post_type_archive( VLT_CPT::POST_TYPE ) || is_tax( [ VLT_CPT::TAX_CATEGORY, VLT_CPT::TAX_TAG ] ) ) {
			return true;
		}
		if ( is_singular() ) {
			$post_id = (int) get_queried_object_id();
			if ( $post_id ) {
				$post = get_post( $post_id );
				if ( $post && strpos( (string) $post->post_content, 'ka-videos-root' ) !== false ) {
					return true;
				}
				$elementor_data = get_post_meta( $post_id, '_elementor_data', true );
				if ( is_string( $elementor_data ) && strpos( $elementor_data, 'ka-videos-root' ) !== false ) {
					return true;
				}
			}
		}
		return false;
	}

	private static function enqueue_carnotv_assets() {
		if ( self::$assets_enqueued ) {
			return;
		}
		self::$assets_enqueued = true;

		wp_enqueue_style( 'vlt-carnotv' );
		wp_enqueue_script( 'vlt-carnotv' );
		wp_localize_script(
			'vlt-carnotv',
			'karnoCarnoTvConfig',
			[
				'metaApi'     => rest_url( self::NAMESPACE . '/videos-meta' ),
				'channelName' => 'آکادمی کارنو · سپهر علیمحمدی',
				'avatarUrl'   => 'https://sepehralimohammadi.com/wp-content/uploads/2026/10/sepehr-alimohammadi1.webp',
			]
		);
	}

	// -------------------------------------------------------------------------
	// Formatting helpers (Persian / Aparat style)
	// -------------------------------------------------------------------------

	public static function to_persian_digits( $value ) {
		return strtr(
			(string) $value,
			[
				'0' => '۰', '1' => '۱', '2' => '۲', '3' => '۳', '4' => '۴',
				'5' => '۵', '6' => '۶', '7' => '۷', '8' => '۸', '9' => '۹',
			]
		);
	}

	/**
	 * Format duration as MM:SS or H:MM:SS.
	 *
	 * @param int $seconds
	 * @return string
	 */
	public static function format_duration( $seconds ) {
		$seconds = max( 0, (int) $seconds );
		$h       = (int) floor( $seconds / 3600 );
		$m       = (int) floor( ( $seconds % 3600 ) / 60 );
		$s       = $seconds % 60;
		$raw     = $h > 0 ? sprintf( '%d:%02d:%02d', $h, $m, $s ) : sprintf( '%02d:%02d', $m, $s );
		return self::to_persian_digits( $raw );
	}

	/**
	 * Format view count in Aparat style (e.g. ۲۴۵, ۱.۴ هزار, ۲.۱ میلیون).
	 *
	 * @param int $count
	 * @return string
	 */
	public static function format_views_aparat( $count ) {
		$count = max( 0, (int) $count );
		if ( $count < 1000 ) {
			return self::to_persian_digits( $count );
		}
		if ( $count < 999950 ) {
			$str = preg_replace( '/\.0$/', '', number_format( $count / 1000, 1, '.', '' ) );
			return self::to_persian_digits( $str ) . ' هزار';
		}
		$str = preg_replace( '/\.0$/', '', number_format( $count / 1000000, 1, '.', '' ) );
		return self::to_persian_digits( $str ) . ' میلیون';
	}

	/**
	 * Format relative publish date in Aparat Persian style.
	 *
	 * @param int $from_gmt
	 * @param int $to_gmt
	 * @return string
	 */
	public static function format_relative_time_fa( $from_gmt, $to_gmt ) {
		$diff = max( 0, (int) $to_gmt - (int) $from_gmt );

		if ( $diff < 60 ) {
			return 'هم‌اکنون';
		}
		if ( $diff < 3600 ) {
			$mins = max( 1, (int) floor( $diff / 60 ) );
			return self::to_persian_digits( $mins ) . ' دقیقه پیش';
		}
		if ( $diff < 86400 ) {
			$hours = max( 1, (int) floor( $diff / 3600 ) );
			return self::to_persian_digits( $hours ) . ' ساعت پیش';
		}
		if ( $diff < 7 * 86400 ) {
			$days = max( 1, (int) floor( $diff / 86400 ) );
			return self::to_persian_digits( $days ) . ' روز پیش';
		}
		if ( $diff < 30 * 86400 ) {
			$weeks = max( 1, (int) floor( $diff / ( 7 * 86400 ) ) );
			return self::to_persian_digits( $weeks ) . ' هفته پیش';
		}
		if ( $diff < 365 * 86400 ) {
			$months = max( 1, (int) floor( $diff / ( 30 * 86400 ) ) );
			return self::to_persian_digits( $months ) . ' ماه پیش';
		}
		$years = max( 1, (int) floor( $diff / ( 365 * 86400 ) ) );
		return self::to_persian_digits( $years ) . ' سال پیش';
	}

	/**
	 * Convert a MySQL datetime string (`post_date`) into a Jalali (Shamsi) date in Persian.
	 *
	 * @param string $mysql_date
	 * @return string
	 */
	public static function format_jalali_date( $mysql_date ) {
		if ( empty( $mysql_date ) || '0000-00-00' === substr( (string) $mysql_date, 0, 10 ) ) {
			return '';
		}
		$formatted = mysql2date( 'Y-n-j', $mysql_date, false );
		if ( ! $formatted || strpos( $formatted, '-' ) === false ) {
			return '';
		}
		[ $gy, $gm, $gd ] = array_map( 'intval', explode( '-', $formatted ) );

		$g_d_m = [ 0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334 ];
		$gy2   = ( $gm > 2 ) ? ( $gy + 1 ) : $gy;
		$days  = 355666 + ( 365 * $gy ) + (int) ( ( $gy2 + 3 ) / 4 ) - (int) ( ( $gy2 + 99 ) / 100 )
			+ (int) ( ( $gy2 + 399 ) / 400 ) + $gd + $g_d_m[ $gm - 1 ];

		$jy   = -1595 + ( 33 * (int) ( $days / 12053 ) );
		$days %= 12053;
		$jy   += 4 * (int) ( $days / 1461 );
		$days %= 1461;
		if ( $days > 365 ) {
			$jy   += (int) ( ( $days - 1 ) / 365 );
			$days  = ( $days - 1 ) % 365;
		}
		if ( $days < 186 ) {
			$jm = 1 + (int) ( $days / 31 );
			$jd = 1 + ( $days % 31 );
		} else {
			$jm = 7 + (int) ( ( $days - 186 ) / 30 );
			$jd = 1 + ( ( $days - 186 ) % 30 );
		}

		$months = [
			1  => 'فروردین',
			2  => 'اردیبهشت',
			3  => 'خرداد',
			4  => 'تیر',
			5  => 'مرداد',
			6  => 'شهریور',
			7  => 'مهر',
			8  => 'آبان',
			9  => 'آذر',
			10 => 'دی',
			11 => 'بهمن',
			12 => 'اسفند',
		];

		$month_name = $months[ $jm ] ?? '';
		return self::to_persian_digits( $jd ) . ' ' . $month_name . ' ' . self::to_persian_digits( $jy );
	}
}
