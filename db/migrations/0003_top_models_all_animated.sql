-- Every scene is an AI-animated clip (no photo zoom/pan "photo motion"), and the
-- registry holds only the three top models, all served by the Higgsfield API
-- (https://api.higgsfield.ai). Cost is not a selection criterion; quality is.

-- Scenes: "still_motion" is gone. Existing rows become animated scenes.
UPDATE scenes SET treatment = 'animate', still_motion_effect = NULL WHERE treatment = 'still_motion';
UPDATE scenes SET still_motion_effect = NULL WHERE still_motion_effect IS NOT NULL;
ALTER TABLE scenes DROP CONSTRAINT IF EXISTS scenes_treatment_check;
ALTER TABLE scenes ADD CONSTRAINT scenes_treatment_check CHECK (treatment IN ('animate', 'end_card'));

-- Registry: replace every earlier entry (pins on them are removed by ON DELETE CASCADE).
DELETE FROM model_registry;

INSERT INTO model_registry (model_id, provider, display_name, endpoint, status, status_reason, enabled, pros, cons, best_for, avoid_for,
  start_image_support, min_duration, max_duration, allowed_durations, aspect_ratios, resolution, quality_tier, cost_per_second, latency_s,
  prompt_guidelines, request_config, evidence_links, evaluated_on, evaluator, registry_version)
VALUES
('kling-4-0', 'higgsfield', 'Kling 4.0', '/kling-video/v4.0/image-to-video', 'usable',
 'Top-tier model, approved by Rample', true,
 'Most realistic human motion: hands working with tools, people, faces and hair. Strong physics and natural, controllable camera moves. 1080p, 3 to 30 s.',
 'No native audio. Framing follows the start photo.',
 '["hands with tools","face visible","back-of-person","hair close-up","camera push"]'::jsonb, '[]'::jsonb,
 true, 3, 30, '[]'::jsonb, '["9:16"]'::jsonb, '1080p', 10, 0, 180,
 'Describe the subject action first with precise physical verbs, then one continuous camera move. One action per clip. Say the background stays exactly as in the source photo.',
 '{"submit":{"method":"POST","path":"/kling-video/v4.0/image-to-video","id_path":"request_id","body":{"image_url":"{{start_image_url}}","prompt":"{{prompt}}","duration":"{{duration}}","resolution":"1080p"}},"poll":{"method":"GET","path":"/requests/{{id}}/status","status_path":"status","output_path":"video.url","success":["completed"],"failure":["failed","nsfw","canceled","cancelled"]},"cancel":{"method":"POST","path":"/requests/{{id}}/cancel","only_when":["queued"]}}'::jsonb,
 '["https://open.higgsfield.ai/models/kling-video/v4.0/image-to-video/api-reference"]'::jsonb, NULL, NULL, 1),
('seedance-2-5', 'higgsfield', 'Seedance 2.5', '/bytedance/seedance-2.5/image-to-video', 'usable',
 'Top-tier model, approved by Rample', true,
 'Most cinematic camera work and atmosphere: sweeping interiors, storefronts, light and environment motion (steam, plants, water, fabric). High-bitrate 1080p, 4 to 30 s.',
 'Clips are at least 4 s (trimmed to the scene in assembly). Framing follows the start photo.',
 '["camera push","wide interior","storefront exterior","environment motion","subtle light change"]'::jsonb, '[]'::jsonb,
 true, 4, 30, '[]'::jsonb, '["9:16"]'::jsonb, '1080p', 10, 0, 180,
 'Lead with the camera move and the atmosphere (light, steam, movement in the space), then the subject. Cinematic but grounded. Say the background stays exactly as in the source photo.',
 '{"submit":{"method":"POST","path":"/bytedance/seedance-2.5/image-to-video","id_path":"request_id","body":{"image_url":"{{start_image_url}}","prompt":"{{prompt}}","duration":"{{duration}}","resolution":"1080p","bitrate_mode":"high","generate_audio":false}},"poll":{"method":"GET","path":"/requests/{{id}}/status","status_path":"status","output_path":"video.url","success":["completed"],"failure":["failed","nsfw","canceled","cancelled"]},"cancel":{"method":"POST","path":"/requests/{{id}}/cancel","only_when":["queued"]}}'::jsonb,
 '["https://docs.higgsfield.ai/docs/models/seedance-2-5/image-to-video.md"]'::jsonb, NULL, NULL, 1),
('wan-3-0-prime', 'higgsfield', 'Wan 3.0 Prime', '/alibaba/wan-3.0-prime/image-to-video', 'usable',
 'Top-tier model, approved by Rample', true,
 'Highest fidelity to the source photo: products, finished work, food, textures and fine detail stay exactly as photographed. Deep Thinking prompt planning, 1080p, 2 to 30 s.',
 'Less suited to fast, complex human action than Kling 4.0.',
 '["product detail","subtle light change","environment motion","hair close-up"]'::jsonb, '[]'::jsonb,
 true, 2, 30, '[]'::jsonb, '["9:16"]'::jsonb, '1080p', 10, 0, 180,
 'Describe exactly what moves and how subtly; keep the product or finished work unchanged and in focus. Say the background stays exactly as in the source photo.',
 '{"submit":{"method":"POST","path":"/alibaba/wan-3.0-prime/image-to-video","id_path":"request_id","body":{"image_url":"{{start_image_url}}","prompt":"{{prompt}}","duration":"{{duration}}","resolution":"1080p","aspect_ratio":"9:16","generate_audio":false,"enable_thinking":true}},"poll":{"method":"GET","path":"/requests/{{id}}/status","status_path":"status","output_path":"video.url","success":["completed"],"failure":["failed","nsfw","canceled","cancelled"]},"cancel":{"method":"POST","path":"/requests/{{id}}/cancel","only_when":["queued"]}}'::jsonb,
 '["https://open.higgsfield.ai/models/alibaba/wan-3.0-prime/image-to-video/api-reference"]'::jsonb, NULL, NULL, 1);

UPDATE registry_meta SET global_version = global_version + 1 WHERE id = 1;
