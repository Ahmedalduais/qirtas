//! Provider network probes.
//!
//! These run in Rust rather than the webview on purpose: several APIs (for
//! example `api.kilo.ai`) answer the request but send no CORS headers, so
//! `fetch()` from the UI fails with an opaque network error even though the
//! endpoint is perfectly reachable from native code.

use std::time::{Duration, Instant};

use serde::Serialize;
use serde_json::Value;

use crate::agent_runtime::ProviderInput;

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ProviderModel {
    pub id: String,
    /// The catalogue's own `isFree` flag. Kilo marks some free routes
    /// (`openrouter/free`, `kilo-auto/free`) without a `:free` suffix.
    pub free: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderModels {
    pub models: Vec<ProviderModel>,
    pub latency_ms: u64,
}

fn trim_base(url: &str) -> String {
    url.trim()
        .trim_end_matches('/')
        .trim_end_matches("/models")
        .to_string()
}

fn models_url(input: &ProviderInput) -> Result<String, String> {
    let base = trim_base(&input.base_url);
    if base.is_empty() {
        return Err("missing-url".into());
    }
    let key = input.api_key.trim();
    match input.kind.as_str() {
        "google" => {
            if key.is_empty() {
                return Err("missing-key".into());
            }
            Ok(format!("{base}/models?key={}", urlencode(key)))
        }
        _ => Ok(format!("{base}/models")),
    }
}

/// Minimal percent-encoding for an API key placed in a query string.
fn urlencode(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    for byte in value.bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(byte as char)
            }
            other => out.push_str(&format!("%{other:02X}")),
        }
    }
    out
}

/// Kilo is recognised by host, not only by provider kind, because the endpoint
/// can also be typed into the Custom tab.
fn is_kilo_endpoint(input: &ProviderInput) -> bool {
    if input.kind == "openkilo" {
        return true;
    }
    reqwest::Url::parse(input.base_url.trim())
        .ok()
        .and_then(|url| url.host_str().map(|host| host.to_ascii_lowercase()))
        .map(|host| host == "kilo.ai" || host.ends_with(".kilo.ai"))
        .unwrap_or(false)
}

/// True when the request goes to Kilo on the shared `anonymous` key. Only that
/// key is limited to free routes; a real Kilo key may call the paid catalogue,
/// so filtering it out would hide models the account can actually use.
fn uses_shared_kilo_key(input: &ProviderInput) -> bool {
    is_kilo_endpoint(input) && input.api_key.trim() == "anonymous"
}

/// Reads both wire shapes (`{ data: [...] }` for OpenRouter-style gateways and
/// `{ models: [...] }` for Google), keeping the free flag each entry declares.
fn model_entries(payload: &Value) -> Vec<ProviderModel> {
    let list = payload
        .get("models")
        .and_then(Value::as_array)
        .or_else(|| payload.get("data").and_then(Value::as_array))
        .cloned()
        .unwrap_or_default();

    let mut models: Vec<ProviderModel> = Vec::new();
    for entry in list {
        let (raw, declared_free) = match &entry {
            Value::String(name) => (name.clone(), false),
            Value::Object(map) => {
                let raw = map
                    .get("id")
                    .or_else(|| map.get("name"))
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_string();
                let free = map
                    .get("isFree")
                    .and_then(Value::as_bool)
                    .or_else(|| map.get("free").and_then(Value::as_bool))
                    .unwrap_or(false);
                (raw, free)
            }
            _ => (String::new(), false),
        };

        let id = raw.trim().trim_start_matches("models/").to_string();
        if id.is_empty() {
            continue;
        }
        let lower = id.to_ascii_lowercase();
        let named_free =
            lower.ends_with(":free") || lower.ends_with("/free") || lower.ends_with("-free");
        let free = declared_free || named_free;
        if !models.iter().any(|model| model.id == id) {
            models.push(ProviderModel { id, free });
        }
    }
    models
}

fn filter_models(kilo: bool, models: &mut Vec<ProviderModel>) {
    // Kilo's public `anonymous` key only authorises free routes; every paid
    // model answers `401 PAID_MODEL_AUTH_REQUIRED`. Trust the catalogue's
    // `isFree` flag as well as the `:free` suffix.
    if kilo {
        models.retain(|model| model.free);
    }
}

#[cfg(test)]
fn ids(models: &[ProviderModel]) -> Vec<&str> {
    models.iter().map(|model| model.id.as_str()).collect()
}

/// Lists the models a provider offers, using the same auth the agent will use.
#[tauri::command]
pub async fn provider_models(provider: ProviderInput) -> Result<ProviderModels, String> {
    let url = models_url(&provider)?;
    // Kilo's full catalogue is ~600 KB and can take 25s on a cold cache, so the
    // timeout is generous; a shorter one aborts mid-body with a decode error.
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(60))
        .build()
        .map_err(|error| error.to_string())?;

    let mut request = client.get(&url);
    let key = provider.api_key.trim();
    if provider.kind != "google" && !key.is_empty() {
        request = request.bearer_auth(key);
    }

    let started = Instant::now();
    let response = request.send().await.map_err(|error| {
        if error.is_timeout() {
            "request timed out".to_string()
        } else {
            format!("network error: {error}")
        }
    })?;
    let latency_ms = started.elapsed().as_millis() as u64;

    let status = response.status();
    let body = response
        .text()
        .await
        .map_err(|error| format!("could not read the response: {error}"))?;

    if !status.is_success() {
        let snippet: String = body.chars().take(400).collect();
        return Err(format!("HTTP {}: {snippet}", status.as_u16()));
    }

    let payload: Value = serde_json::from_str(&body).map_err(|error| {
        format!(
            "not JSON ({error}): {}",
            body.chars().take(200).collect::<String>()
        )
    })?;
    let mut models = model_entries(&payload);
    filter_models(uses_shared_kilo_key(&provider), &mut models);

    Ok(ProviderModels { models, latency_ms })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extracts_ids_from_both_wire_shapes() {
        let openai = serde_json::json!({
            "data": [{ "id": "gpt-4o" }, { "id": "gpt-4o" }, { "id": "o3" }]
        });
        assert_eq!(ids(&model_entries(&openai)), vec!["gpt-4o", "o3"]);

        let google = serde_json::json!({
            "models": [{ "name": "models/gemini-2.5-pro" }, { "name": "models/gemini-2.5-flash" }]
        });
        assert_eq!(
            ids(&model_entries(&google)),
            vec!["gemini-2.5-pro", "gemini-2.5-flash"]
        );
    }

    #[test]
    fn builds_the_models_url_per_provider() {
        let custom = ProviderInput {
            kind: "custom".into(),
            base_url: "https://api.kilo.ai/api/openrouter/".into(),
            api_key: "anonymous".into(),
            model: String::new(),
            headers: Vec::new(),
        };
        assert_eq!(
            models_url(&custom).unwrap(),
            "https://api.kilo.ai/api/openrouter/models"
        );

        let google = ProviderInput {
            kind: "google".into(),
            base_url: "https://generativelanguage.googleapis.com/v1beta/models".into(),
            api_key: "a b".into(),
            model: String::new(),
            headers: Vec::new(),
        };
        assert_eq!(
            models_url(&google).unwrap(),
            "https://generativelanguage.googleapis.com/v1beta/models?key=a%20b"
        );
    }

    /// Kilo keeps free routes flagged with `isFree` even when the id has no
    /// `:free` suffix (`openrouter/free`), and drops everything else.
    #[test]
    fn kilo_catalogue_keeps_every_free_route() {
        let payload = serde_json::json!({
            "data": [
                { "id": "openai/gpt-4o", "isFree": false },
                { "id": "cohere/north-mini-code:free" },
                { "id": "openrouter/free", "isFree": true },
                { "id": "kilo-auto/free", "isFree": true },
                { "id": "stealth/glyph-cluster", "isFree": true },
                { "id": "nvidia/nemotron-3.5-lightning:FREE", "isFree": true }
            ]
        });

        let mut models = model_entries(&payload);
        filter_models(true, &mut models);
        assert_eq!(
            ids(&models),
            vec![
                "cohere/north-mini-code:free",
                "openrouter/free",
                "kilo-auto/free",
                "stealth/glyph-cluster",
                "nvidia/nemotron-3.5-lightning:FREE",
            ]
        );

        let mut untouched = model_entries(&payload);
        filter_models(false, &mut untouched);
        assert_eq!(untouched.len(), 6, "other providers keep their catalogue");
    }

    /// A real Kilo key can call paid routes, so the catalogue must not be
    /// trimmed just because the host is Kilo.
    #[test]
    fn a_real_kilo_key_keeps_the_paid_catalogue() {
        let shared = ProviderInput {
            kind: "openkilo".into(),
            base_url: "https://api.kilo.ai/api/openrouter".into(),
            api_key: "anonymous".into(),
            model: String::new(),
            headers: Vec::new(),
        };
        assert!(uses_shared_kilo_key(&shared));

        let paid = ProviderInput {
            kind: "openkilo".into(),
            base_url: "https://api.kilo.ai/api/openrouter".into(),
            api_key: "kilo_abc123".into(),
            model: String::new(),
            headers: Vec::new(),
        };
        assert!(!uses_shared_kilo_key(&paid));

        // The same key on a non-Kilo host is never filtered.
        let other = ProviderInput {
            kind: "custom".into(),
            base_url: "https://api.openai.com/v1".into(),
            api_key: "anonymous".into(),
            model: String::new(),
            headers: Vec::new(),
        };
        assert!(!uses_shared_kilo_key(&other));
    }

    /// The Kilo URL can arrive through the Custom tab too, so the filter must
    /// follow the endpoint rather than the tab that sent it.
    #[test]
    fn kilo_is_detected_from_the_host_not_only_the_kind() {
        let custom = ProviderInput {
            kind: "custom".into(),
            base_url: "https://api.kilo.ai/api/openrouter/".into(),
            api_key: "anonymous".into(),
            model: String::new(),
            headers: Vec::new(),
        };
        assert!(is_kilo_endpoint(&custom));

        let built_in = ProviderInput {
            kind: "openkilo".into(),
            base_url: String::new(),
            api_key: "anonymous".into(),
            model: String::new(),
            headers: Vec::new(),
        };
        assert!(is_kilo_endpoint(&built_in), "kind alone is enough");

        for url in [
            "https://api.openai.com/v1",
            "https://generativelanguage.googleapis.com/v1beta",
            "not a url",
        ] {
            let other = ProviderInput {
                kind: "custom".into(),
                base_url: url.into(),
                api_key: "k".into(),
                model: String::new(),
                headers: Vec::new(),
            };
            assert!(!is_kilo_endpoint(&other), "{url} must not be filtered");
        }
    }

    #[test]
    fn kilo_models_url_matches_the_agent_endpoint() {
        let kilo = ProviderInput {
            kind: "openkilo".into(),
            base_url: "https://api.kilo.ai/api/openrouter/".into(),
            api_key: "anonymous".into(),
            model: String::new(),
            headers: Vec::new(),
        };
        assert_eq!(
            models_url(&kilo).unwrap(),
            "https://api.kilo.ai/api/openrouter/models"
        );
    }

    /// Real round-trip through the same HTTP stack the app uses.
    ///
    /// Network access is opt-in so `cargo test` stays hermetic and fast:
    /// `CERSEI_LIVE_TESTS=1 cargo test provider_models_reaches_kilo -- --nocapture`
    #[tokio::test]
    async fn provider_models_reaches_kilo() {
        if std::env::var_os("CERSEI_LIVE_TESTS").is_none() {
            eprintln!("skipping live Kilo probe: set CERSEI_LIVE_TESTS=1 to run it");
            return;
        }
        let provider = ProviderInput {
            // Deliberately the Custom tab: the endpoint alone must trigger the
            // free-only filter.
            kind: "custom".into(),
            base_url: "https://api.kilo.ai/api/openrouter/".into(),
            api_key: "anonymous".into(),
            model: String::new(),
            headers: Vec::new(),
        };
        let result = provider_models(provider).await.expect("probe failed");
        assert!(!result.models.is_empty(), "no models returned");
        assert!(
            result.models.iter().all(|model| model.free),
            "the anonymous key must only see free models"
        );
        assert!(
            result
                .models
                .iter()
                .any(|model| !model.id.ends_with(":free")),
            "free routes without a :free suffix must stay: {:?}",
            ids(&result.models)
        );
    }
}
