/**
 * Cloudflare Worker proxy for Choco.
 * Keeps your YouTube API key 100% hidden inside Cloudflare's environment secrets.
 *
 * Setup in Cloudflare Dashboard:
 * 1. Create a Worker and paste this code.
 * 2. Go to Settings -> Variables & Secrets -> Add a Secret named: CHOCO_YOUTUBE_API_KEY
 * 3. Paste your Google YouTube Data API v3 key as the value and deploy.
 */

export default {
  async fetch(request, env) {
    // Allow requests from your Choco frontend (CORS)
    const corsHeaders = {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
    };

    if (request.method === 'OPTIONS') {
      return new Response(null, { headers: corsHeaders });
    }

    try {
      const url = new URL(request.url);

      // Only handle API search requests at /api/search; pass everything else to static assets
      if (url.pathname !== '/api/search') {
        if (env.ASSETS) {
          return env.ASSETS.fetch(request);
        }
        return new Response('Not found', { status: 404, headers: corsHeaders });
      }
      const query = url.searchParams.get('q') || 'TED-Ed';
      const level = url.searchParams.get('level') || '';
      const raw = url.searchParams.get('raw') === '1';

      if (!env.CHOCO_YOUTUBE_API_KEY) {
        return new Response(
          JSON.stringify({ error: 'Missing CHOCO_YOUTUBE_API_KEY secret in Cloudflare.' }),
          { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
        );
      }

      // Build YouTube Data API v3 search URL using your hidden secret key
      // When raw=1 (for educational channels like TED-Ed / National Geographic), don't append "B2 English"
      const searchQuery = raw ? query : (level ? `${query} ${level} English` : query);
      const ytUrl = new URL('https://www.googleapis.com/youtube/v3/search');
      ytUrl.searchParams.set('part', 'snippet');
      ytUrl.searchParams.set('type', 'video');
      ytUrl.searchParams.set('videoEmbeddable', 'true');
      ytUrl.searchParams.set('relevanceLanguage', 'en');
      ytUrl.searchParams.set('maxResults', '6');
      ytUrl.searchParams.set('q', searchQuery);
      ytUrl.searchParams.set('key', env.CHOCO_YOUTUBE_API_KEY);

      const ytRes = await fetch(ytUrl.toString());
      if (!ytRes.ok) {
        throw new Error(`YouTube API error: ${ytRes.status}`);
      }

      const data = await ytRes.json();

      // Format cleanly to match Choco's video card structure
      const videos = (data.items || []).map((item, idx) => ({
        id: item.id.videoId,
        title: item.snippet.title,
        channel: item.snippet.channelTitle,
        level: level || 'A2',
        duration: 'YouTube',
        variant: idx % 6,
        thumbnailUrl: item.snippet.thumbnails?.high?.url || item.snippet.thumbnails?.default?.url,
        videoUrl: `https://www.youtube.com/embed/${item.id.videoId}`,
        // Fallback placeholder sentences until transcript/translation API is connected
        sentences: [],
        vocab: []
      }));

      return new Response(JSON.stringify({ videos }), {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    } catch (err) {
      return new Response(
        JSON.stringify({ error: err.message || 'Failed to fetch videos' }),
        { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }
  }
};
