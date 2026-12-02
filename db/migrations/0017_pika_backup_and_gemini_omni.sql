-- Pika API (https://api.dev.pika.art, key in PIKA_API_KEY):
-- 1. Each Higgsfield model gets a Pika backup that runs the same model. When
--    Higgsfield refuses a submit (out of credits, missing key, model blocked),
--    the scene is sent to Pika instead. Request bodies follow Pika's catalog
--    (GET /catalog/apis/{api_id}?expand=inputs, December 2026); prices are
--    Pika's quotes for a 5 s 1080p clip.
-- 2. Gemini Omni 1.2 Flash, Google's newest video model, joins the models
--    Claude can pick. It is only on Pika (Higgsfield's API does not offer it).

UPDATE model_registry SET request_config = request_config || jsonb_build_object('backup', '{
  "provider": "pika", "cost_per_second": 0.235,
  "submit": {"method": "POST", "path": "/v1/media/kling/kling-4.0/image-to-video", "id_path": "id",
    "body": {"image_url": "{{start_image_url}}", "prompt": "{{prompt}}", "duration": "{{duration}}", "resolution": "1080p"}},
  "poll": {"method": "GET", "path": "/v1/media/jobs/{{id}}", "status_path": "status", "output_path": "output.video.url", "success": ["completed"], "failure": ["failed", "cancelled"]},
  "cancel": null
}'::jsonb) WHERE model_id = 'kling-4-0';

UPDATE model_registry SET request_config = request_config || jsonb_build_object('backup', '{
  "provider": "pika", "cost_per_second": 0.6568,
  "submit": {"method": "POST", "path": "/v1/media/bytedance/seedance-2.5/image-to-video", "id_path": "id",
    "body": {"image_url": "{{start_image_url}}", "prompt": "{{prompt}}", "duration": "{{duration}}", "resolution": "1080p", "bitrate_mode": "high", "generate_audio": false}},
  "poll": {"method": "GET", "path": "/v1/media/jobs/{{id}}", "status_path": "status", "output_path": "output.video.url", "success": ["completed"], "failure": ["failed", "cancelled"]},
  "cancel": null
}'::jsonb) WHERE model_id = 'seedance-2-5';

UPDATE model_registry SET request_config = request_config || jsonb_build_object('backup', '{
  "provider": "pika", "cost_per_second": 0.21,
  "submit": {"method": "POST", "path": "/v1/media/alibaba/wan3.0-video-prime/image-to-video", "id_path": "id",
    "body": {"first_frame_url": "{{start_image_url}}", "prompt": "{{prompt}}", "duration": "{{duration}}", "resolution": "1080p", "ratio": "9:16", "audio": false}},
  "poll": {"method": "GET", "path": "/v1/media/jobs/{{id}}", "status_path": "status", "output_path": "output.video.url", "success": ["completed"], "failure": ["failed", "cancelled"]},
  "cancel": null
}'::jsonb) WHERE model_id = 'wan-3-0-prime';

INSERT INTO model_registry (model_id, provider, display_name, endpoint, status, status_reason, enabled, pros, cons, best_for, avoid_for,
  start_image_support, min_duration, max_duration, allowed_durations, aspect_ratios, resolution, quality_tier, cost_per_second, latency_s,
  prompt_guidelines, request_config, evidence_links, evaluated_on, evaluator, registry_version)
VALUES
('gemini-omni-1-2-flash', 'pika', 'Gemini Omni 1.2 Flash', '/v1/media/google/gemini-omni-1.2-flash/image-to-video', 'usable',
 'Top-tier model, added by Rample; served through the Pika API', true,
 'Google''s newest video model. Understands the photo and the prompt deeply: follows detailed, multi-part directions closely, with realistic physics, lighting and camera moves. Native 9:16, 3 to 15 s, 1080p.',
 'Served only through Pika (needs PIKA_API_KEY). Clips are at most 15 s. 1080p is upscaled by Google from 720p. Always generates sound, which Rample removes.',
 '["camera push","environment motion","subtle light change","wide interior","hands with tools","face visible"]'::jsonb, '[]'::jsonb,
 true, 3, 15, '[]'::jsonb, '["9:16"]'::jsonb, '1080p', 10, 0.1214, 180,
 'Write it like a director''s note: the subject and the exact action, then the camera move, then the light and atmosphere. Ask for no speech, no on-screen text and no added objects. Say the background stays exactly as in the source photo.',
 '{"submit":{"method":"POST","path":"/v1/media/google/gemini-omni-1.2-flash/image-to-video","id_path":"id","body":{"image_urls":["{{start_image_url}}"],"prompt":"{{prompt}}","duration":"{{duration}}","resolution":"1080p","aspect_ratio":"9:16"}},"poll":{"method":"GET","path":"/v1/media/jobs/{{id}}","status_path":"status","output_path":"output.video.url","success":["completed"],"failure":["failed","cancelled"]},"cancel":null}'::jsonb,
 '["https://dev.pika.art/llms/google/gemini-omni-1.2-flash/image-to-video","https://ai.google.dev/gemini-api/docs/omni"]'::jsonb, NULL, NULL, 1)
ON CONFLICT (model_id) DO NOTHING;

UPDATE registry_meta SET global_version = global_version + 1 WHERE id = 1;
