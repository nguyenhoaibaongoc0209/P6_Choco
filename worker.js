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

    // Only intercept /api/search for YouTube API calls.
    // All other requests (/, /index.html, etc.) serve your static assets.
    if (url.pathname !== '/api/search') {
      if (env.ASSETS) {
        return env.ASSETS.fetch(request);
      }
      return new Response('Not found', { status: 404, headers: corsHeaders });
    }

    try {
      const query = (url.searchParams.get('q') || 'english conversation').trim();
      const level = (url.searchParams.get('level') || '').trim().toUpperCase();
      const maxResults = url.searchParams.get('max') || '12';
      const pageToken = (url.searchParams.get('pageToken') || '').trim();
      // 'short' = under 4 min (great for shadowing!), 'medium' = 4-20 min, 'any' = unrestricted
      const duration = (url.searchParams.get('duration') || 'any').trim().toLowerCase();

      if (!env.CHOCO_YOUTUBE_API_KEY) {
        return new Response(
          JSON.stringify({ error: 'Missing CHOCO_YOUTUBE_API_KEY secret in Cloudflare.' }),
          { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
        );
      }

      const searchQuery = query;
      const ytUrl = new URL('https://www.googleapis.com/youtube/v3/search');
      ytUrl.searchParams.set('part', 'snippet');
      ytUrl.searchParams.set('type', 'video');
      ytUrl.searchParams.set('videoEmbeddable', 'true');
      ytUrl.searchParams.set('maxResults', maxResults);
      ytUrl.searchParams.set('q', searchQuery);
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
  },
};
