import { createHash } from 'node:crypto'
import { audioQualities } from './audio-adaptive.mjs'

const PROTOCOL_VERSION = 3
const SERVER_FEATURES = ['playback_plan_v3', 'plan_source_duration_v1', 'sequenced_progress_v1']
const HLS_CHANNELS = 2

const FORMATS = {
  mp3: { container: 'mp3', containers: ['mp3'], codec: 'mp3', mime: 'audio/mpeg' },
  m4b: { container: 'mp4', containers: ['m4b', 'm4a', 'mp4'], codec: 'aac', mime: 'audio/mp4' },
  m4a: { container: 'mp4', containers: ['m4a', 'm4b', 'mp4'], codec: 'aac', mime: 'audio/mp4' },
  mp4: { container: 'mp4', containers: ['mp4', 'm4a', 'm4b'], codec: 'aac', mime: 'audio/mp4' },
  aac: { container: 'aac', containers: ['aac'], codec: 'aac', mime: 'audio/aac' },
  flac: { container: 'flac', containers: ['flac'], codec: 'flac', mime: 'audio/flac' },
  ogg: { container: 'ogg', containers: ['ogg', 'oga'], codec: 'vorbis', mime: 'audio/ogg' },
  opus: { container: 'ogg', containers: ['opus', 'ogg'], codec: 'opus', mime: 'audio/ogg' },
  wav: { container: 'wav', containers: ['wav'], codec: 'pcm', mime: 'audio/wav' },
}

const lower = list => Array.isArray(list) ? list.filter(v => typeof v === 'string').map(v => v.toLowerCase()) : []

function terminal(message, reason = 'audio_conversion_unsupported') {
  return {
    protocol_version: PROTOCOL_VERSION,
    server_features: SERVER_FEATURES,
    outcome: 'adaptation_unavailable',
    terminal: { reason, message, retryable: false },
  }
}

function refusal(body, profile) {
  const original = body.client_playback_context?.deliveries?.original_http
  if (!profile) return 'Unsupported audio format'
  if (original?.enabled !== true || original.supported_on_device !== true)
    return 'Direct playback is disabled for this device'
  if (!lower(original.containers).some(container => profile.containers.includes(container)))
    return 'Unsupported audio container'
  if (!lower(original.audio_decode_codecs).includes(profile.codec)) return 'Unsupported audio codec'
  return null
}

function hlsSupported(body) {
  const hls = body.client_playback_context?.deliveries?.hls
  if (hls?.enabled !== true || hls.supported_on_device !== true) return false
  const containers = lower(hls.containers)
  if (containers.length && !containers.some(name => ['hls', 'mpegts', 'ts'].includes(name))) return false
  const decode = lower(hls.audio_decode_codecs)
  if ((decode.length || lower(hls.audio_passthrough_codecs).length) && !decode.includes('aac')) return false
  const max = hls.max_channels
  return !(Number.isInteger(max) && max > 0 && HLS_CHANNELS > max)
}

function digest(...parts) {
  return createHash('sha256').update(parts.join('\0')).digest('hex')
}

export function siloPlan({ body, sessionId, streamUrl, hlsUrl, asset, codec, startSeconds, expiresAt }) {
  const format = String(asset?.format ?? '').toLowerCase()
  const profile = Object.hasOwn(FORMATS, format) && { ...FORMATS[format] }
  if (profile && codec) profile.codec = codec.startsWith('pcm_') ? 'pcm' : codec
  const durationSeconds = asset.durationMs / 1000
  const bitrateKbps = Math.ceil(asset.sizeBytes * 8 / asset.durationMs)
  const { rates, pinned } = audioQualities(body.quality_preference, body.bandwidth_cap_kbps)
  const capped = body.bandwidth_cap_kbps > 0 && bitrateKbps > body.bandwidth_cap_kbps
  const reason = refusal(body, profile)
  const hls = Boolean((reason || capped || pinned) && profile && hlsUrl && hlsSupported(body))
  if ((capped && !hls) || (!rates.length && (reason || pinned || capped)))
    return terminal('No compatible audio stream fits this bandwidth cap', 'bitrate_policy_unavailable')
  if (reason && !hls) return terminal(reason)
  if (pinned && !hls) return terminal('The selected quality requires HLS')
  const fileId = body.file_id
  const delivery = hls ? 'server_transcode_hls' : 'original_http'

  return {
    protocol_version: PROTOCOL_VERSION,
    server_features: SERVER_FEATURES,
    outcome: 'playable',
    session_id: sessionId,
    playback_plan: {
      protocol_version: PROTOCOL_VERSION,
      plan_id: `plan:${digest(sessionId, body.playback_attempt_id, fileId, delivery).slice(0, 32)}`,
      plan_attempt_key: `v3:${digest(body.playback_attempt_id, delivery, fileId).slice(0, 16)}`,
      session_id: sessionId,
      expires_at: expiresAt,
      delivery,
      stream: hls
        ? {
            url: hlsUrl,
            protocol: 'hls',
            container: 'hls',
            mime_type: 'application/vnd.apple.mpegurl',
            headers: {},
            header_refresh: 'none',
          }
        : {
            url: streamUrl,
            protocol: 'http_progressive',
            container: profile.container,
            mime_type: profile.mime,
            headers: {},
            header_refresh: 'none',
          },
      timeline: {
        source_start_seconds: startSeconds,
        stream_origin_seconds: 0,
        player_start_seconds: startSeconds,
        timeline_offset_seconds: 0,
        can_seek_anywhere: true,
        seek_restoration: 'player_position',
      },
      selected_tracks: {},
      effective_recipe: hls
        ? { audio_codec: 'aac', audio_channels: HLS_CHANNELS, audio_layout: 'stereo', bitrate_kbps: rates.at(-1) }
        : { audio_codec: profile.codec, bitrate_kbps: bitrateKbps },
      claims: {
        video: { hdr10: false, hdr10_plus: false, hlg: false, dolby_vision: false },
        audio: hls
          ? { codec: 'aac', passthrough: false, atmos_preserved: false, reason: 'server_audio_adaptation' }
          : { codec: profile.codec, passthrough: false, atmos_preserved: false, reason: 'client_decode_supported' },
        subtitles: { ass_styling_preserved: false, bitmap_overlay: false, bitmap_sidecar: false },
      },
      subtitle: { mode: 'off', inventory: [] },
      transformations: hls
        ? [{ name: 'audio_to_aac', executor: 'server', recipe_version: '4', validated_claims: ['audio_decode'] }]
        : [],
      applied_quirks: [],
      runtime_corrections: [],
      available_qualities: hls
        ? rates.map(rate => ({ label: rate + 'k', display_name: rate + ' kbps AAC', bitrate_kbps: rate, preserves_source: false }))
        : [{ label: 'original', display_name: 'Original', bitrate_kbps: bitrateKbps, preserves_source: true }],
      degradation_warnings: hls
        ? [{ code: 'audio_converted', message: 'The selected audio track is converted to AAC stereo for HLS delivery.' }]
        : [],
      decision_reason: hls ? 'hls_audio_adaptation' : 'validated_original_playback',
      requested_media_file_id: fileId,
      effective_media_file_id: fileId,
      source: {
        media_file_id: fileId,
        duration_seconds: durationSeconds,
        container: profile.container,
        audio_codec: profile.codec,
        bitrate_kbps: bitrateKbps,
        hdr10_plus: false,
        dv_enhancement_layer: 'none',
      },
      subtitle_fidelity_policy: 'allow_simplified_rendering',
    },
  }
}
