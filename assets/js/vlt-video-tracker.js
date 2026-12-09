/* Video Lead Tracker — Video Event + Range Tracker (Phase 11 + 12) */
/* global vltConfig, vltState, vltApiFetch */

( function () {
	'use strict';

	var cfg           = window.vltConfig || {};
	var VIDEO_KEY     = cfg.videoKey    || '';
	var heartbeatSecs = ( cfg.settings && cfg.settings.heartbeatInterval ) || 10;
	var minValidRange = ( cfg.settings && cfg.settings.minValidRange )     || 1;

	// -------------------------------------------------------------------------
	// Boot — triggered by vlt-frontend.js after video becomes visible
	// -------------------------------------------------------------------------

	document.addEventListener( 'vlt:videoReady', function ( e ) {
		var detail   = ( e && e.detail ) || {};
		var wrapper  = detail.wrapper || document.querySelector( '.vlt-wrapper' );
		if ( ! wrapper ) return;

		var el = wrapper.querySelector( 'video.vlt-video' );
		if ( ! el || el.getAttribute( 'data-vlt-tracked' ) === '1' ) return;
		el.setAttribute( 'data-vlt-tracked', '1' );

		initTracker( el, detail.videoKey || wrapper.getAttribute( 'data-video-key' ) || VIDEO_KEY );
	} );

	function initTracker( videoEl, instanceVideoKey ) {
		if ( ! instanceVideoKey ) return;

		// ---- Phase 11: event tracking state ----
		var isSeeking        = false;
		var heartbeatTimer   = null;

		// ---- Phase 12: range tracking state ----
		var isPlaying        = false;
		var rangeStart       = null;   // video time (seconds) when current range began
		var wasPlayingOnSeek = false;  // whether we were playing when seeking started

		attachVideoListeners();
		attachUnloadListeners();

		// ---------------------------------------------------------------------
		// HTML5 video event listeners (Phase 11)
		// ---------------------------------------------------------------------

		function attachVideoListeners() {
			videoEl.addEventListener( 'loadedmetadata', onLoadedMetadata );
			videoEl.addEventListener( 'play',           onPlay );
			videoEl.addEventListener( 'pause',          onPause );
			videoEl.addEventListener( 'seeking',        onSeeking );
			videoEl.addEventListener( 'seeked',         onSeeked );
			videoEl.addEventListener( 'ended',          onEnded );
			videoEl.addEventListener( 'ratechange',     onRateChange );
			videoEl.addEventListener( 'error',          onError );
			// timeupdate intentionally not forwarded — heartbeat covers progress.
		}

		function onLoadedMetadata() {
			sendEvent( 'video_loaded', { duration_seconds: videoEl.duration || null } );
		}

		function onPlay() {
			isPlaying = true;
			startRange();
			sendEvent( 'play' );
			startHeartbeat();
		}

		function onPause() {
			stopHeartbeat();
			if ( isSeeking ) return; // suppress spurious pause fired during seek

			isPlaying = false;
			if ( ! videoEl.ended ) {
				commitRange( 'pause' );
				sendEvent( 'pause' );
				sendExitEvent( 'pause' );
			}
		}

		function onSeeking() {
			isSeeking = true;
			if ( isPlaying ) {
				commitRange( 'seek' );
				wasPlayingOnSeek = true;
			}
			sendEvent( 'seek_start' );
		}

		function onSeeked() {
			isSeeking = false;
			sendEvent( 'seek_end' );
			// If video was playing before the seek, restart the range at new position.
			if ( wasPlayingOnSeek && ! videoEl.paused ) {
				startRange();
			}
			wasPlayingOnSeek = false;
		}

		function onEnded() {
			stopHeartbeat();
			isPlaying = false;
			commitRange( 'ended' );
			sendEvent( 'ended' );
			sendExitEvent( 'ended' );
		}

		function onRateChange() {
			sendEvent( 'rate_change' );
		}

		function onError() {
			isPlaying  = false;
			rangeStart = null;
			sendEvent( 'error', { error_code: videoEl.error ? videoEl.error.code : null } );
		}

		// ---------------------------------------------------------------------
		// Heartbeat — video progress + range checkpoint (Phases 10/12)
		// ---------------------------------------------------------------------

		function startHeartbeat() {
			stopHeartbeat();
			heartbeatTimer = setInterval( function () {
				if ( ! videoEl || videoEl.paused || videoEl.ended ) return;
				sendEvent( 'heartbeat' );
				commitRange( 'heartbeat' ); // save current segment and restart
				startRange();
			}, heartbeatSecs * 1000 );
		}

		function stopHeartbeat() {
			if ( heartbeatTimer ) {
				clearInterval( heartbeatTimer );
				heartbeatTimer = null;
			}
		}

		// ---------------------------------------------------------------------
		// Unload listeners — commit on page hide / close (Phase 12)
		// ---------------------------------------------------------------------

		function attachUnloadListeners() {
			document.addEventListener( 'visibilitychange', function () {
				if ( document.hidden && isPlaying ) {
					commitRangeBeacon( 'page_hidden' );
					sendExitBeacon( 'hidden' );
				}
			} );

			window.addEventListener( 'pagehide', function () {
				if ( isPlaying ) {
					commitRangeBeacon( 'unload' );
					sendExitBeacon( 'unload' );
				}
			} );

			if ( ! ( 'onpagehide' in window ) ) {
				window.addEventListener( 'beforeunload', function () {
					if ( isPlaying ) {
						commitRangeBeacon( 'unload' );
						sendExitBeacon( 'unload' );
					}
				} );
			}
		}

		// ---------------------------------------------------------------------
		// Range tracking (Phase 12)
		// ---------------------------------------------------------------------

		function startRange() {
			rangeStart = videoEl ? videoEl.currentTime : null;
		}

		function commitRange( reason ) {
			if ( rangeStart === null || ! videoEl ) return;
			if ( ! window.vltState || ! window.vltState.sessionUuid ) return;

			var toSecond = videoEl.currentTime;
			var duration = toSecond - rangeStart;

			if ( toSecond <= rangeStart || duration < minValidRange ) {
				rangeStart = null;
				return;
			}

			var body = buildRangeBody( rangeStart, toSecond, reason );
			rangeStart = null;

			if ( window.vltApiFetch ) {
				window.vltApiFetch( 'track/video-range', body ).catch( function () {} );
			}
		}

		function commitRangeBeacon( reason ) {
			if ( rangeStart === null || ! videoEl ) return;
			if ( ! window.vltState || ! window.vltState.sessionUuid ) return;

			var toSecond = videoEl.currentTime;
			var duration = toSecond - rangeStart;

			if ( toSecond <= rangeStart || duration < minValidRange ) {
				rangeStart = null;
				return;
			}

			var payload = JSON.stringify( buildRangeBody( rangeStart, toSecond, reason ) );
			rangeStart  = null;

			sendBeaconOrKeepalive( ( cfg.restBase || '' ) + 'track/video-range', payload );
		}

		function buildRangeBody( fromSecond, toSecond, reason ) {
			return {
				visitor_uuid:     window.vltState.visitorUuid,
				session_uuid:     window.vltState.sessionUuid,
				lead_id:          window.vltState.leadId || null,
				video_key:        instanceVideoKey,
				from_second:      fromSecond,
				to_second:        toSecond,
				duration_seconds: toSecond - fromSecond,
				playback_rate:    videoEl ? videoEl.playbackRate : null,
				committed_reason: reason,
			};
		}

		// ---------------------------------------------------------------------
		// Exit point tracking (Phase 24)
		// ---------------------------------------------------------------------

		function sendExitEvent( reason ) {
			if ( ! videoEl ) return;
			sendEvent( 'video_exit', { exit_reason: reason } );
		}

		function sendExitBeacon( reason ) {
			if ( ! videoEl ) return;
			if ( ! window.vltState || ! window.vltState.sessionUuid ) return;

			var body = {
				visitor_uuid:       window.vltState.visitorUuid,
				session_uuid:       window.vltState.sessionUuid,
				lead_id:            window.vltState.leadId || null,
				video_key:          instanceVideoKey,
				event_type:         'video_exit',
				video_time_seconds: videoEl.currentTime,
				exit_reason:        reason,
			};

			sendBeaconOrKeepalive( ( cfg.restBase || '' ) + 'track/video-event', JSON.stringify( body ) );
		}

		function sendBeaconOrKeepalive( url, payload ) {
			var nonce = cfg.nonce || '';
			var sent  = false;

			if ( navigator.sendBeacon ) {
				var beaconUrl = nonce
					? url + ( url.indexOf( '?' ) === -1 ? '?' : '&' ) + '_wpnonce=' + encodeURIComponent( nonce )
					: url;
				sent = navigator.sendBeacon( beaconUrl, new Blob( [ payload ], { type: 'application/json' } ) );
			}

			if ( ! sent ) {
				fetch( url, {
					method:    'POST',
					headers:   { 'Content-Type': 'application/json', 'X-WP-Nonce': nonce },
					body:      payload,
					keepalive: true,
				} ).catch( function () {} );
			}
		}

		// ---------------------------------------------------------------------
		// Video event dispatch (Phase 11)
		// ---------------------------------------------------------------------

		function sendEvent( eventType, extra ) {
			if ( ! window.vltState || ! window.vltState.sessionUuid ) return;

			var body = {
				visitor_uuid:       window.vltState.visitorUuid,
				session_uuid:       window.vltState.sessionUuid,
				lead_id:            window.vltState.leadId || null,
				video_key:          instanceVideoKey,
				event_type:         eventType,
				video_time_seconds: videoEl ? videoEl.currentTime  : null,
				playback_rate:      videoEl ? videoEl.playbackRate  : null,
				duration_seconds:   ( videoEl && videoEl.duration ) ? videoEl.duration : null,
			};

			if ( extra ) Object.assign( body, extra );

			if ( window.vltApiFetch ) {
				window.vltApiFetch( 'track/video-event', body ).catch( function () {} );
			}
		}
	}

} )();
