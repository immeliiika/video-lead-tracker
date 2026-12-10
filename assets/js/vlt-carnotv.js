/* CarnoTV Archive — Aparat-style Hover Preview, Metadata & Prominent Watch Button */
/* global karnoCarnoTvConfig */

( function () {
	'use strict';

	var cfg        = window.karnoCarnoTvConfig || {};
	var META_API   = cfg.metaApi || '/wp-json/karno/v1/videos-meta';
	var CHANNEL    = cfg.channelName || 'آکادمی کارنو · سپهر علیمحمدی';
	var AVATAR_URL = cfg.avatarUrl || 'https://sepehralimohammadi.com/wp-content/uploads/2026/10/sepehr-alimohammadi1.webp';

	var MAX_POOLED_VIDEOS = 6;
	var HOVER_INTENT_MS   = 110;

	var metaBySlug        = Object.create( null );
	var inFlightSlugs     = Object.create( null );
	var activePreviewCard = null;
	var videoPool         = [];

	function toPersianDigits( val ) {
		return String( val ).replace( /\d/g, function ( d ) {
			return '۰۱۲۳۴۵۶۷۸۹'[ Number( d ) ];
		} );
	}

	function formatDurationFa( seconds ) {
		var sec = Math.max( 0, Math.floor( Number( seconds ) || 0 ) );
		if ( sec <= 0 ) {
			return '';
		}
		var h   = Math.floor( sec / 3600 );
		var m   = Math.floor( ( sec % 3600 ) / 60 );
		var s   = sec % 60;
		var pad = function ( n ) { return n < 10 ? '0' + n : String( n ); };
		var raw = h > 0 ? ( h + ':' + pad( m ) + ':' + pad( s ) ) : ( pad( m ) + ':' + pad( s ) );
		return toPersianDigits( raw );
	}

	function extractSlugFromHref( href ) {
		if ( ! href ) {
			return '';
		}
		try {
			var url   = new URL( href, window.location.origin );
			var parts = url.pathname.replace( /\/+$/, '' ).split( '/' );
			var last  = parts[ parts.length - 1 ] || '';
			return decodeURIComponent( last );
		} catch ( e ) {
			return '';
		}
	}

	function createPlayButtonContent() {
		var frag = document.createDocumentFragment();

		var svgNS = 'http://www.w3.org/2000/svg';
		var svg   = document.createElementNS( svgNS, 'svg' );
		svg.setAttribute( 'viewBox', '0 0 24 24' );
		svg.setAttribute( 'fill', 'currentColor' );
		svg.setAttribute( 'aria-hidden', 'true' );
		var poly = document.createElementNS( svgNS, 'polygon' );
		poly.setAttribute( 'points', '7,5 19,12 7,19' );
		svg.appendChild( poly );

		var label = document.createElement( 'span' );
		label.textContent = 'مشاهده ویدیو';

		frag.appendChild( svg );
		frag.appendChild( label );
		return frag;
	}

	function ensureDurationBadge( thumbWrap, text ) {
		if ( ! thumbWrap || ! text ) {
			return;
		}
		var badge = thumbWrap.querySelector( '.ka-duration-badge' );
		if ( ! badge ) {
			badge = document.createElement( 'span' );
			badge.className = 'ka-duration-badge';
			thumbWrap.appendChild( badge );
		}
		badge.textContent = text;
	}

	function evictOldestVideoFromPool( exceptCard ) {
		videoPool = videoPool.filter( function ( c ) {
			return c && document.body.contains( c );
		} );
		while ( videoPool.length >= MAX_POOLED_VIDEOS ) {
			var oldest = videoPool.shift();
			if ( ! oldest || oldest === exceptCard ) {
				if ( oldest === exceptCard && videoPool.length < MAX_POOLED_VIDEOS ) {
					videoPool.push( oldest );
					break;
				}
				continue;
			}
			var oldVid = oldest.querySelector( '.ka-preview-video' );
			if ( oldVid ) {
				oldVid.pause();
				oldVid.classList.remove( 'is-visible' );
				oldVid.removeAttribute( 'src' );
				try { oldVid.load(); } catch ( e ) {}
				oldVid.remove();
			}
			oldest.classList.remove( 'is-previewing', 'is-preview-loading' );
		}
	}

	function stopPreview( card ) {
		if ( ! card ) {
			return;
		}
		if ( card._kaHoverTimer ) {
			clearTimeout( card._kaHoverTimer );
			card._kaHoverTimer = 0;
		}
		card.classList.remove( 'is-preview-loading', 'is-previewing' );
		var video = card.querySelector( '.ka-preview-video' );
		if ( video ) {
			video.classList.remove( 'is-visible' );
			video.pause();
			if ( video.readyState >= 1 ) {
				try { video.currentTime = 0; } catch ( e ) {}
			}
		}
		if ( activePreviewCard === card ) {
			activePreviewCard = null;
		}
	}

	function startPreview( card ) {
		var videoUrl = card.dataset.kaVideoUrl || '';
		if ( ! videoUrl ) {
			return;
		}

		if ( activePreviewCard && activePreviewCard !== card ) {
			stopPreview( activePreviewCard );
		}
		activePreviewCard = card;

		var thumbWrap = card.querySelector( '.ka-thumb-wrap' );
		var thumbLink = card.querySelector( '.ka-thumb-link' );
		if ( ! thumbWrap || ! thumbLink ) {
			return;
		}

		var video = thumbLink.querySelector( '.ka-preview-video' );
		if ( ! video ) {
			evictOldestVideoFromPool( card );

			video = document.createElement( 'video' );
			video.className   = 'ka-preview-video';
			video.muted       = true;
			video.defaultMuted = true;
			video.playsInline = true;
			video.loop        = true;
			video.preload     = 'metadata';
			video.setAttribute( 'muted', '' );
			video.setAttribute( 'playsinline', '' );
			video.setAttribute( 'loop', '' );
			video.setAttribute( 'aria-hidden', 'true' );
			video.setAttribute( 'tabindex', '-1' );

			video.addEventListener( 'playing', function () {
				if ( activePreviewCard !== card ) {
					video.pause();
					return;
				}
				card.classList.remove( 'is-preview-loading' );
				card.classList.add( 'is-previewing' );
				video.classList.add( 'is-visible' );
			} );

			video.addEventListener( 'loadedmetadata', function () {
				if ( ! thumbWrap.querySelector( '.ka-duration-badge' ) && video.duration ) {
					ensureDurationBadge( thumbWrap, formatDurationFa( video.duration ) );
				}
			} );

			video.addEventListener( 'error', function () {
				card.classList.remove( 'is-preview-loading', 'is-previewing' );
				video.classList.remove( 'is-visible' );
			} );

			thumbLink.appendChild( video );
			videoPool.push( card );
		}

		if ( ! video.getAttribute( 'src' ) ) {
			video.src = videoUrl;
		}

		if ( ! video.classList.contains( 'is-visible' ) ) {
			card.classList.add( 'is-preview-loading' );
		}

		video.muted = true;
		var playPromise = video.play();
		if ( playPromise && typeof playPromise.catch === 'function' ) {
			playPromise.catch( function () {
				card.classList.remove( 'is-preview-loading', 'is-previewing' );
				video.classList.remove( 'is-visible' );
			} );
		}
	}

	function bindHoverPreview( card ) {
		if ( card.dataset.kaHoverBound === '1' ) {
			return;
		}
		card.dataset.kaHoverBound = '1';

		var onEnter = function ( e ) {
			if ( e && e.pointerType === 'touch' ) {
				return;
			}
			if ( ! card.dataset.kaVideoUrl ) {
				return;
			}
			if ( card._kaHoverTimer ) {
				clearTimeout( card._kaHoverTimer );
			}
			card._kaHoverTimer = setTimeout( function () {
				card._kaHoverTimer = 0;
				startPreview( card );
			}, HOVER_INTENT_MS );
		};

		var onLeave = function () {
			stopPreview( card );
		};

		if ( window.PointerEvent ) {
			card.addEventListener( 'pointerenter', onEnter );
			card.addEventListener( 'pointerleave', onLeave );
		} else {
			card.addEventListener( 'mouseenter', onEnter );
			card.addEventListener( 'mouseleave', onLeave );
		}
	}

	function enhanceCardStructure( card ) {
		if ( card.dataset.kaEnhanced === '1' ) {
			return card.dataset.kaSlug || '';
		}
		card.dataset.kaEnhanced = '1';

		var thumbWrap = card.querySelector( '.ka-thumb-wrap' );
		var thumbLink = card.querySelector( '.ka-thumb-link' );
		var titleLink = card.querySelector( '.ka-card-link' );
		var href      = ( thumbLink && thumbLink.getAttribute( 'href' ) ) || ( titleLink && titleLink.getAttribute( 'href' ) ) || '';
		var slug      = extractSlugFromHref( href );
		card.dataset.kaSlug = slug;

		if ( thumbWrap && ! thumbWrap.querySelector( '.ka-preview-progress' ) ) {
			var progress = document.createElement( 'span' );
			progress.className = 'ka-preview-progress';
			progress.setAttribute( 'aria-hidden', 'true' );
			thumbWrap.appendChild( progress );
		}

		// Upgrade "مشاهده ویدیو" into a clear button
		var readBtn = card.querySelector( 'a.ka-card-read' );
		if ( readBtn ) {
			readBtn.textContent = '';
			readBtn.appendChild( createPlayButtonContent() );
		}

		// Insert Aparat-style channel + views/date block below title
		var body = card.querySelector( '.ka-card-body' );
		var foot = card.querySelector( '.ka-card-foot' );
		if ( body && foot && ! body.querySelector( '.ka-aparat-info' ) ) {
			var info = document.createElement( 'div' );
			info.className = 'ka-aparat-info';

			var channelRow = document.createElement( 'div' );
			channelRow.className = 'ka-channel-row';

			var avatar = document.createElement( 'img' );
			avatar.className = 'ka-channel-avatar';
			avatar.src       = AVATAR_URL;
			avatar.alt       = '';
			avatar.loading   = 'lazy';
			avatar.setAttribute( 'aria-hidden', 'true' );

			var channelName = document.createElement( 'span' );
			channelName.className   = 'ka-channel-name';
			channelName.textContent = CHANNEL;

			channelRow.appendChild( avatar );
			channelRow.appendChild( channelName );

			var metaRow = document.createElement( 'div' );
			metaRow.className = 'ka-card-meta';
			var sk = document.createElement( 'span' );
			sk.className = 'ka-meta-skeleton';
			sk.setAttribute( 'aria-hidden', 'true' );
			metaRow.appendChild( sk );

			info.appendChild( channelRow );
			info.appendChild( metaRow );
			body.insertBefore( info, foot );
		}

		bindHoverPreview( card );
		return slug;
	}

	function applyMetaToCard( card, meta ) {
		if ( ! card || ! meta || card.dataset.kaMetaApplied === '1' ) {
			return;
		}
		card.dataset.kaMetaApplied = '1';

		if ( meta.video_url ) {
			card.dataset.kaVideoUrl = meta.video_url;
		}

		var thumbWrap = card.querySelector( '.ka-thumb-wrap' );
		if ( thumbWrap && meta.duration_formatted ) {
			ensureDurationBadge( thumbWrap, meta.duration_formatted );
		}

		// Fallback poster if WP featured image wasn't attached
		var thumbLink = card.querySelector( '.ka-thumb-link' );
		if ( thumbLink && ! thumbLink.querySelector( '.ka-thumb-img' ) && meta.poster_url ) {
			var titleEl = card.querySelector( '.ka-card-title' );
			var img     = document.createElement( 'img' );
			img.className = 'ka-thumb-img';
			img.src       = meta.poster_url;
			img.alt       = titleEl ? titleEl.textContent : '';
			img.loading   = 'lazy';
			thumbLink.appendChild( img );
		}

		var metaRow = card.querySelector( '.ka-card-meta' );
		if ( metaRow ) {
			metaRow.textContent = '';

			var viewsSpan = document.createElement( 'span' );
			viewsSpan.className   = 'ka-meta-item ka-meta-views';
			viewsSpan.textContent = ( meta.views_formatted || '۰' ) + ' بازدید';
			if ( meta.views_exact_fa ) {
				viewsSpan.title = meta.views_exact_fa + ' بازدید';
			}
			metaRow.appendChild( viewsSpan );

			if ( meta.published_relative ) {
				var dot = document.createElement( 'span' );
				dot.className   = 'ka-meta-dot';
				dot.textContent = '·';
				dot.setAttribute( 'aria-hidden', 'true' );
				metaRow.appendChild( dot );

				var dateEl = document.createElement( 'time' );
				dateEl.className   = 'ka-meta-item ka-meta-date';
				dateEl.textContent = meta.published_relative;
				if ( meta.published_at ) {
					dateEl.setAttribute( 'datetime', meta.published_at );
				}
				if ( meta.published_jalali ) {
					dateEl.title = 'تاریخ انتشار: ' + meta.published_jalali;
				}
				metaRow.appendChild( dateEl );
			}
		}
	}

	function applyCachedMetaToAllCards( gridEl ) {
		var cards = gridEl.querySelectorAll( '.ka-card' );
		for ( var i = 0; i < cards.length; i++ ) {
			var card = cards[ i ];
			var slug = card.dataset.kaSlug;
			if ( slug && metaBySlug[ slug ] ) {
				applyMetaToCard( card, metaBySlug[ slug ] );
			} else if ( slug && ! inFlightSlugs[ slug ] ) {
				var sk = card.querySelector( '.ka-meta-skeleton' );
				if ( sk ) {
					var metaRow = card.querySelector( '.ka-card-meta' );
					if ( metaRow ) metaRow.textContent = '';
				}
			}
		}
	}

	function fetchMissingMeta( slugs, gridEl ) {
		var toFetch = [];
		for ( var i = 0; i < slugs.length; i++ ) {
			var s = slugs[ i ];
			if ( s && ! metaBySlug[ s ] && ! inFlightSlugs[ s ] ) {
				inFlightSlugs[ s ] = true;
				toFetch.push( s );
			}
		}
		if ( ! toFetch.length ) {
			return;
		}

		var sep = META_API.indexOf( '?' ) === -1 ? '?' : '&';
		var url = META_API + sep + 'slugs=' + encodeURIComponent( toFetch.join( ',' ) );

		fetch( url, { credentials: 'same-origin', cache: 'no-store' } )
			.then( function ( r ) { return r.ok ? r.json() : null; } )
			.then( function ( res ) {
				if ( res && res.bySlug ) {
					Object.keys( res.bySlug ).forEach( function ( k ) {
						metaBySlug[ k ] = res.bySlug[ k ];
					} );
				}
			} )
			.catch( function () {} )
			.then( function () {
				toFetch.forEach( function ( s ) {
					delete inFlightSlugs[ s ];
				} );
				applyCachedMetaToAllCards( gridEl );
			} );
	}

	function enhanceGrid( gridEl ) {
		if ( ! gridEl ) {
			return;
		}
		var cards        = gridEl.querySelectorAll( '.ka-card' );
		var missingSlugs = [];

		for ( var i = 0; i < cards.length; i++ ) {
			var card = cards[ i ];
			var slug = enhanceCardStructure( card );
			if ( slug ) {
				if ( metaBySlug[ slug ] ) {
					applyMetaToCard( card, metaBySlug[ slug ] );
				} else {
					missingSlugs.push( slug );
				}
			}
		}

		if ( missingSlugs.length ) {
			fetchMissingMeta( missingSlugs, gridEl );
		}
	}

	function initCarnoTv() {
		var rootEl = document.getElementById( 'ka-videos-root' );
		var gridEl = document.getElementById( 'ka-videos-grid' );
		if ( ! rootEl || ! gridEl ) {
			return;
		}
		if ( gridEl.dataset.kaCarnoInit === '1' ) {
			return;
		}
		gridEl.dataset.kaCarnoInit = '1';

		enhanceGrid( gridEl );

		if ( window.MutationObserver ) {
			var observer = new MutationObserver( function () {
				if ( activePreviewCard && ! gridEl.contains( activePreviewCard ) ) {
					stopPreview( activePreviewCard );
				}
				enhanceGrid( gridEl );
			} );
			observer.observe( gridEl, { childList: true } );
		}

		document.addEventListener( 'visibilitychange', function () {
			if ( document.hidden && activePreviewCard ) {
				stopPreview( activePreviewCard );
			}
		} );
	}

	if ( document.readyState === 'loading' ) {
		document.addEventListener( 'DOMContentLoaded', initCarnoTv );
	} else {
		initCarnoTv();
	}
} )();
