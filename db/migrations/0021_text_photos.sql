-- Photos with text (signs, logos, menus): in production, Wan 3.0 Prime and Gemini Omni
-- warped that text far more often than Kling 4.0 and Seedance 2.5. "visible text" in
-- avoid_for is enforced as a hard rule in routing, fallbacks and visual-check re-renders.
UPDATE model_registry SET avoid_for = avoid_for || '["visible text"]'::jsonb
  WHERE model_id IN ('wan-3-0-prime', 'gemini-omni-1-2-flash') AND NOT avoid_for ? 'visible text';
UPDATE model_registry SET best_for = best_for || '["visible text"]'::jsonb
  WHERE model_id IN ('kling-4-0', 'seedance-2-5') AND NOT best_for ? 'visible text';
