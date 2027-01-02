export default {
  async fetch(request, env) {
    const corsHeaders = {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
    };

    if (request.method === 'OPTIONS') {
      return new Response(null, { headers: corsHeaders });
    }

    const url = new URL(request.url);

    // 1) /api/search — YouTube Data API v3 search proxy
    if (url.pathname === '/api/search') {
      try {
        const query = (url.searchParams.get('q') || 'english conversation').trim();
        const level = (url.searchParams.get('level') || '').trim().toUpperCase();
        const maxResults = url.searchParams.get('max') || '12';
        const pageToken = (url.searchParams.get('pageToken') || '').trim();
        const duration = (url.searchParams.get('duration') || 'any').trim().toLowerCase();

        if (!env.CHOCO_YOUTUBE_API_KEY) {
          return new Response(
            JSON.stringify({ error: 'Missing CHOCO_YOUTUBE_API_KEY secret in Cloudflare.' }),
            { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
          );
        }

        const ytUrl = new URL('https://www.googleapis.com/youtube/v3/search');
        ytUrl.searchParams.set('part', 'snippet');
        ytUrl.searchParams.set('type', 'video');
        ytUrl.searchParams.set('videoEmbeddable', 'true');
        ytUrl.searchParams.set('maxResults', maxResults);
        ytUrl.searchParams.set('q', query);
        ytUrl.searchParams.set('relevanceLanguage', 'en');
        if (duration === 'short' || duration === 'medium' || duration === 'long') {
          ytUrl.searchParams.set('videoDuration', duration);
        }
        if (pageToken) ytUrl.searchParams.set('pageToken', pageToken);
        ytUrl.searchParams.set('key', env.CHOCO_YOUTUBE_API_KEY);

        const ytRes = await fetch(ytUrl.toString());
        if (!ytRes.ok) {
          const errText = await ytRes.text();
          return new Response(
            JSON.stringify({ error: `YouTube API error (${ytRes.status})`, details: errText }),
            { status: ytRes.status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
          );
        }

        const data = await ytRes.json();

        const videos = (data.items || [])
          .filter((item) => item.id && item.id.videoId)
          .map((item, idx) => ({
            id: item.id.videoId,
            title: item.snippet.title,
            channel: item.snippet.channelTitle,
            level: level || 'All',
            duration: duration === 'short' ? 'Short' : (duration === 'medium' ? '4–20 min' : 'YouTube'),
            variant: idx % 6,
            thumbnailUrl:
              item.snippet.thumbnails?.high?.url ||
              item.snippet.thumbnails?.medium?.url ||
              item.snippet.thumbnails?.default?.url,
            videoUrl: `https://www.youtube.com/embed/${item.id.videoId}`,
            sentences: [],
            vocab: [],
          }));

        return new Response(JSON.stringify({ videos, nextPageToken: data.nextPageToken || '' }), {
          headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        });
      } catch (err) {
        return new Response(
          JSON.stringify({ error: err.message || 'Failed to fetch videos' }),
          { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
        );
      }
    }

    // 2) /api/transcript — Free YouTube English caption fetcher
    if (url.pathname === '/api/transcript') {
      const videoId = (url.searchParams.get('id') || '').trim();
      if (!videoId) {
        return new Response(
          JSON.stringify({ error: 'Missing video id parameter.' }),
          { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
        );
      }

      try {
        const watchRes = await fetch(`https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`, {
          headers: {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
            'Accept-Language': 'en-US,en;q=0.9',
          },
        });

        if (!watchRes.ok) {
          return new Response(
            JSON.stringify({ error: `Could not load video page (${watchRes.status}).`, segments: [] }),
            { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
          );
        }

        const html = await watchRes.text();
        const match = html.match(/"captionTracks":\s*(\[.*?\])/);
        if (!match) {
          return new Response(
            JSON.stringify({ error: 'No captions found for this video.', segments: [] }),
            { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
          );
        }

        let tracks = [];
        try {
          tracks = JSON.parse(match[1]);
        } catch (e) {
          return new Response(
            JSON.stringify({ error: 'Could not parse caption tracks.', segments: [] }),
            { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
          );
        }

        // Prefer English manual captions, then any English track, then the first available track
        const track =
          tracks.find((t) => t.languageCode === 'en' && t.kind !== 'asr') ||
          tracks.find((t) => t.languageCode && t.languageCode.startsWith('en')) ||
          tracks[0];

        if (!track || !track.baseUrl) {
          return new Response(
            JSON.stringify({ error: 'No usable caption URL found.', segments: [] }),
            { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
          );
        }

        const capUrl = track.baseUrl + '&fmt=json3';
        const capRes = await fetch(capUrl);
        if (!capRes.ok) {
          return new Response(
            JSON.stringify({ error: 'Could not download captions.', segments: [] }),
            { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
          );
        }

        const capData = await capRes.json();
        const segments = (capData.events || [])
          .filter((ev) => Array.isArray(ev.segs) && ev.segs.length > 0)
          .map((ev) => {
            const text = ev.segs
              .map((s) => s.utf8 || '')
              .join('')
              .replace(/\s+/g, ' ')
              .trim();
            return {
              start: (ev.tStartMs || 0) / 1000,
              dur: (ev.dDurationMs || 2500) / 1000,
              text,
            };
          })
          .filter((s) => s.text.length > 0);

        return new Response(JSON.stringify({ segments }), {
          headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        });
      } catch (err) {
        return new Response(
          JSON.stringify({ error: err.message || 'Transcript fetch failed.', segments: [] }),
          { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
        );
      }
    }

    // All other requests serve your static assets (index.html, etc.)
    if (env.ASSETS) {
      return env.ASSETS.fetch(request);
    }
    return new Response('Not found', { status: 404, headers: corsHeaders });
  },
};
