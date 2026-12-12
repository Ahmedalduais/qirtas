//! Google Gemini provider: native Gemini API client with streaming support.
//!
//! Uses Google's `generateContent` API directly rather than the OpenAI-compatible
//! shim, enabling access to native Gemini features like safety settings,
//! grounding, and proper multimodal support.

use crate::*;
use cersei_types::*;
use futures::StreamExt;
use tokio::sync::mpsc;

const GEMINI_API_BASE: &str = "https://generativelanguage.googleapis.com/v1beta";

// ─── Gemini provider ────────────────────────────────────────────────────────

pub struct Gemini {
    api_key: String,
    base_url: String,
    default_model: String,
    client: reqwest::Client,
    /// Extra headers from the user's provider settings.
    extra_headers: Vec<(String, String)>,
}

impl Gemini {
    pub fn new(api_key: impl Into<String>) -> Self {
        let base_url = std::env::var("GEMINI_BASE_URL")
            .ok()
            .filter(|u| !u.is_empty())
            .unwrap_or_else(|| GEMINI_API_BASE.to_string());
        Self {
            api_key: api_key.into(),
            base_url,
            default_model: "gemini-3.1-pro-preview".to_string(),
            client: reqwest::Client::new(),
            extra_headers: Vec::new(),
        }
    }

    /// Create from `GOOGLE_API_KEY` or `GEMINI_API_KEY` environment variable.
    pub fn from_env() -> Result<Self> {
        let key = std::env::var("GOOGLE_API_KEY")
            .or_else(|_| std::env::var("GEMINI_API_KEY"))
            .map_err(|_| CerseiError::Auth("GOOGLE_API_KEY or GEMINI_API_KEY not set".into()))?;
        Ok(Self::new(key))
    }

    pub fn builder() -> GeminiBuilder {
        GeminiBuilder::default()
    }
}

#[async_trait::async_trait]
impl Provider for Gemini {
    fn name(&self) -> &str {
        "google"
    }

    fn context_window(&self, model: &str) -> u64 {
        match model {
            m if m.contains("gemini-3.1") => 2_000_000,
            m if m.contains("gemini-3.0") => 1_000_000,
            m if m.contains("gemini-2.0") => 1_000_000,
            m if m.contains("gemini-1.5-pro") => 2_000_000,
            m if m.contains("gemini-1.5-flash") => 1_000_000,
            _ => 1_000_000,
        }
    }

    fn capabilities(&self, model: &str) -> ProviderCapabilities {
        ProviderCapabilities {
            streaming: true,
            tool_use: true,
            vision: true,
            thinking: model.contains("gemini-2.5")
                || model.contains("gemini-3")
                || model.contains("gemini-4"),
            system_prompt: true,
            caching: false,
        }
    }

    async fn complete(&self, request: CompletionRequest) -> Result<CompletionStream> {
        let model = if request.model.is_empty() {
            self.default_model.clone()
        } else {
            request.model.clone()
        };

        // Build a map of tool_use_id → tool_name from conversation history
        let tool_name_map: std::collections::HashMap<String, String> = request
            .messages
            .iter()
            .flat_map(|m| match &m.content {
                MessageContent::Blocks(blocks) => blocks
                    .iter()
                    .filter_map(|b| {
                        if let ContentBlock::ToolUse { id, name, .. } = b {
                            Some((id.clone(), name.clone()))
                        } else {
                            None
                        }
                    })
                    .collect::<Vec<_>>(),
                _ => vec![],
            })
            .collect();

        // Build Gemini-native contents array
        let mut contents: Vec<serde_json::Value> = Vec::new();

        for msg in &request.messages {
            match msg.role {
                Role::User => {
                    let mut parts: Vec<serde_json::Value> = Vec::new();

                    if let MessageContent::Blocks(blocks) = &msg.content {
                        for block in blocks {
                            match block {
                                ContentBlock::Text { text } => {
                                    parts.push(serde_json::json!({ "text": text }));
                                }
                                ContentBlock::Image { source } => {
                                    if let Some(part) = gemini_media_part(
                                        source.media_type.as_deref(),
                                        source.data.as_deref(),
                                        source.url.as_deref(),
                                    ) {
                                        parts.push(part);
                                    }
                                }
                                ContentBlock::Document { source, .. } => {
                                    if let Some(part) = gemini_media_part(
                                        source.media_type.as_deref(),
                                        source.data.as_deref(),
                                        source.url.as_deref(),
                                    ) {
                                        parts.push(part);
                                    }
                                }
                                ContentBlock::ToolResult {
                                    tool_use_id,
                                    content,
                                    ..
                                } => {
                                    // Gemini requires the function NAME, not the call ID
                                    let func_name = tool_name_map
                                        .get(tool_use_id)
                                        .cloned()
                                        .unwrap_or_else(|| tool_use_id.clone());
                                    let content_str = match content {
                                        ToolResultContent::Text(s) => s.clone(),
                                        ToolResultContent::Blocks(blocks) => blocks
                                            .iter()
                                            .filter_map(|b| {
                                                if let ContentBlock::Text { text } = b {
                                                    Some(text.as_str())
                                                } else {
                                                    None
                                                }
                                            })
                                            .collect::<Vec<_>>()
                                            .join("\n"),
                                    };
                                    parts.push(serde_json::json!({
                                        "functionResponse": {
                                            "name": func_name,
                                            "response": { "content": content_str },
                                        }
                                    }));
                                }
                                _ => {}
                            }
                        }
                    } else {
                        parts.push(serde_json::json!({ "text": msg.get_all_text() }));
                    }

                    if !parts.is_empty() {
                        contents.push(serde_json::json!({
                            "role": "user",
                            "parts": parts,
                        }));
                    }
                }
                Role::Assistant => {
                    let mut parts: Vec<serde_json::Value> = Vec::new();

                    if let MessageContent::Blocks(blocks) = &msg.content {
                        for block in blocks {
                            match block {
                                ContentBlock::Text { text } => {
                                    parts.push(serde_json::json!({ "text": text }));
                                }
                                ContentBlock::ToolUse { id, name, input } => {
                                    // Extract fc_id and thoughtSignature from encoded tool_id
                                    // Format: "gemini-tool-N::fc_id::thoughtSignature" or "gemini-tool-N"
                                    let segments: Vec<&str> = id.splitn(3, "::").collect();
                                    let mut fc = serde_json::json!({
                                        "name": name,
                                        "args": input,
                                    });
                                    let mut part_obj = serde_json::Map::new();
                                    if segments.len() >= 3 {
                                        // Has fc_id and thoughtSignature
                                        fc["id"] =
                                            serde_json::Value::String(segments[1].to_string());
                                        part_obj.insert("functionCall".to_string(), fc);
                                        part_obj.insert(
                                            "thoughtSignature".to_string(),
                                            serde_json::Value::String(segments[2].to_string()),
                                        );
                                    } else {
                                        part_obj.insert("functionCall".to_string(), fc);
                                    }
                                    parts.push(serde_json::Value::Object(part_obj));
                                }
                                _ => {}
                            }
                        }
                    } else {
                        parts.push(serde_json::json!({ "text": msg.get_all_text() }));
                    }

                    if !parts.is_empty() {
                        contents.push(serde_json::json!({
                            "role": "model",
                            "parts": parts,
                        }));
                    }
                }
                Role::System => {
                    // System messages handled separately via systemInstruction
                }
            }
        }

        // Build request body
        let mut body = serde_json::json!({
            "contents": contents,
            "generationConfig": {
                "maxOutputTokens": request.max_tokens,
            },
        });

        // System instruction (Gemini's equivalent of system prompt)
        if let Some(system) = &request.system {
            body["systemInstruction"] = serde_json::json!({
                "parts": [{ "text": system }],
            });
        }

        if let Some(temp) = request.temperature {
            body["generationConfig"]["temperature"] = serde_json::json!(temp);
        }

        if !request.stop_sequences.is_empty() {
            body["generationConfig"]["stopSequences"] = serde_json::json!(request.stop_sequences);
        }

        // Thinking models reason by default; `includeThoughts` is what makes the
        // API stream those thoughts back so the UI can show them before tools.
        // `thinking_budget = 0` still disables dynamic thinking explicitly.
        let supports_thoughts = model.contains("gemini-2.5")
            || model.contains("gemini-3")
            || model.contains("gemini-4");
        let budget = request.options.get::<i32>("thinking_budget");
        if supports_thoughts || budget.is_some() {
            // `thinking_budget = 0` means the user turned thinking off: stop
            // asking Gemini to stream thoughts back.
            let mut thinking = serde_json::json!({
                "includeThoughts": supports_thoughts && budget != Some(0)
            });
            if let Some(budget) = budget {
                if model.contains("gemini-3") || model.contains("gemini-4") {
                    // Gemini 3 replaced token budgets with discrete levels;
                    // `thinkingBudget` is silently ignored there, which made the
                    // agent's "thinking off" toggle a no-op.
                    thinking["thinkingLevel"] =
                        serde_json::json!(thinking_level(&model, budget));
                } else if model.contains("gemini-2.5-pro") && budget < 128 {
                    // 2.5 Pro rejects 0..127; 128 is its smallest budget.
                    thinking["thinkingBudget"] = serde_json::json!(128);
                } else {
                    thinking["thinkingBudget"] = serde_json::json!(budget);
                }
            }
            body["generationConfig"]["thinkingConfig"] = thinking;
        }

        // Tool declarations
        if !request.tools.is_empty() {
            let function_declarations: Vec<serde_json::Value> = request
                .tools
                .iter()
                .map(|t| {
                    serde_json::json!({
                        "name": t.name,
                        "description": t.description,
                        "parameters": t.input_schema,
                    })
                })
                .collect();
            body["tools"] = serde_json::json!([{
                "functionDeclarations": function_declarations,
            }]);
        }

        // Safety settings: use least restrictive defaults to avoid unexpected blocks
        body["safetySettings"] = serde_json::json!([
            { "category": "HARM_CATEGORY_HARASSMENT", "threshold": "BLOCK_ONLY_HIGH" },
            { "category": "HARM_CATEGORY_HATE_SPEECH", "threshold": "BLOCK_ONLY_HIGH" },
            { "category": "HARM_CATEGORY_SEXUALLY_EXPLICIT", "threshold": "BLOCK_ONLY_HIGH" },
            { "category": "HARM_CATEGORY_DANGEROUS_CONTENT", "threshold": "BLOCK_ONLY_HIGH" },
        ]);

        // SECURITY: never put the API key in the URL. Use the
        // `x-goog-api-key` header so that reqwest's error `Display` (which
        // prints the URL) cannot leak the secret into logs or error-wrapped
        // output.
        let url = format!(
            "{}/models/{}:streamGenerateContent?alt=sse",
            self.base_url, model
        );

        let (tx, rx) = mpsc::channel(256);

        let mut request = self.client.post(&url);
        for (name, value) in &self.extra_headers {
            request = request.header(name, value);
        }
        let req = request
            .header("x-goog-api-key", &self.api_key)
            .header("content-type", "application/json")
            .json(&body)
            .build()
            .map_err(CerseiError::Http)?;

        let client = self.client.clone();

        tokio::spawn(async move {
            match client.execute(req).await {
                Ok(response) => {
                    if !response.status().is_success() {
                        let status = response.status().as_u16();
                        let body = response.text().await.unwrap_or_default();
                        let _ = tx
                            .send(StreamEvent::Error {
                                message: format!("HTTP {}: {}", status, body),
                            })
                            .await;
                        return;
                    }

                    let _ = tx
                        .send(StreamEvent::MessageStart {
                            id: String::new(),
                            model: String::new(),
                        })
                        .await;

                    let mut stream = response.bytes_stream();
                    let mut buffer = String::new();
                    let mut block_index: usize = 0;
                    let mut total_input_tokens: u64 = 0;
                    let mut total_output_tokens: u64 = 0;
                    let mut saw_function_calls = false;

                    while let Some(chunk) = stream.next().await {
                        match chunk {
                            Ok(bytes) => {
                                buffer.push_str(&String::from_utf8_lossy(&bytes));

                                while let Some(pos) = buffer.find("\n") {
                                    let line = buffer[..pos].to_string();
                                    buffer = buffer[pos + 1..].to_string();

                                    if let Some(data) = line.strip_prefix("data: ") {
                                        let data = data.trim();
                                        if data.is_empty() {
                                            continue;
                                        }

                                        if let Ok(json) =
                                            serde_json::from_str::<serde_json::Value>(data)
                                        {
                                            // Extract usage metadata
                                            if let Some(metadata) = json.get("usageMetadata") {
                                                total_input_tokens = metadata
                                                    .get("promptTokenCount")
                                                    .and_then(|v| v.as_u64())
                                                    .unwrap_or(total_input_tokens);
                                                total_output_tokens = metadata
                                                    .get("candidatesTokenCount")
                                                    .and_then(|v| v.as_u64())
                                                    .unwrap_or(total_output_tokens);
                                            }

                                            // Process candidates
                                            if let Some(candidates) =
                                                json.get("candidates").and_then(|c| c.as_array())
                                            {
                                                for candidate in candidates {
                                                    if let Some(parts) = candidate
                                                        .get("content")
                                                        .and_then(|c| c.get("parts"))
                                                        .and_then(|p| p.as_array())
                                                    {
                                                        for part in parts {
                                                            // Gemini marks thought
                                                            // summaries with
                                                            // `"thought": true`.
                                                            let is_thought = part
                                                                .get("thought")
                                                                .and_then(|t| t.as_bool())
                                                                .unwrap_or(false);

                                                            if let Some(text) = part
                                                                .get("text")
                                                                .and_then(|t| t.as_str())
                                                            {
                                                                let block_type = if is_thought {
                                                                    "thinking"
                                                                } else {
                                                                    "text"
                                                                };
                                                                let _ = tx
                                                                    .send(StreamEvent::ContentBlockStart {
                                                                        index: block_index,
                                                                        block_type: block_type
                                                                            .into(),
                                                                        id: None,
                                                                        name: None,
                                                                    })
                                                                    .await;
                                                                let delta = if is_thought {
                                                                    StreamEvent::ThinkingDelta {
                                                                        index: block_index,
                                                                        thinking: text.to_string(),
                                                                    }
                                                                } else {
                                                                    StreamEvent::TextDelta {
                                                                        index: block_index,
                                                                        text: text.to_string(),
                                                                    }
                                                                };
                                                                let _ = tx.send(delta).await;
                                                                let _ = tx
                                                                    .send(StreamEvent::ContentBlockStop {
                                                                        index: block_index,
                                                                    })
                                                                    .await;
                                                                block_index += 1;
                                                            }

                                                            if let Some(fc) =
                                                                part.get("functionCall")
                                                            {
                                                                saw_function_calls = true;
                                                                let name = fc
                                                                    .get("name")
                                                                    .and_then(|n| n.as_str())
                                                                    .unwrap_or("")
                                                                    .to_string();
                                                                let args = fc
                                                                    .get("args")
                                                                    .cloned()
                                                                    .unwrap_or(
                                                                        serde_json::Value::Object(
                                                                            Default::default(),
                                                                        ),
                                                                    );
                                                                // Capture thoughtSignature (sibling of functionCall at part level, Gemini 3.1+)
                                                                let thought_sig = part
                                                                    .get("thoughtSignature")
                                                                    .and_then(|s| s.as_str())
                                                                    .unwrap_or("");
                                                                // Capture functionCall.id if present
                                                                let fc_id = fc
                                                                    .get("id")
                                                                    .and_then(|s| s.as_str())
                                                                    .unwrap_or("");
                                                                // Encode both in tool_id for roundtrip
                                                                let tool_id =
                                                                    if thought_sig.is_empty() {
                                                                        format!(
                                                                            "gemini-tool-{}",
                                                                            block_index
                                                                        )
                                                                    } else {
                                                                        format!(
                                                                        "gemini-tool-{}::{}::{}",
                                                                        block_index,
                                                                        fc_id,
                                                                        thought_sig
                                                                    )
                                                                    };

                                                                let _ = tx
                                                                    .send(StreamEvent::ContentBlockStart {
                                                                        index: block_index,
                                                                        block_type: "tool_use".into(),
                                                                        id: Some(tool_id),
                                                                        name: Some(name),
                                                                    })
                                                                    .await;
                                                                let _ = tx
                                                                    .send(StreamEvent::InputJsonDelta {
                                                                        index: block_index,
                                                                        partial_json: serde_json::to_string(&args)
                                                                            .unwrap_or_default(),
                                                                    })
                                                                    .await;
                                                                let _ = tx
                                                                    .send(StreamEvent::ContentBlockStop {
                                                                        index: block_index,
                                                                    })
                                                                    .await;
                                                                block_index += 1;
                                                            }
                                                        }
                                                    }

                                                    // Check finish reason
                                                    let finish_reason = candidate
                                                        .get("finishReason")
                                                        .and_then(|r| r.as_str());
                                                    if let Some(reason) = finish_reason {
                                                        let stop = if saw_function_calls {
                                                            StopReason::ToolUse
                                                        } else {
                                                            match reason {
                                                                "STOP" => StopReason::EndTurn,
                                                                "MAX_TOKENS" => {
                                                                    StopReason::MaxTokens
                                                                }
                                                                "SAFETY" => StopReason::EndTurn,
                                                                _ => StopReason::EndTurn,
                                                            }
                                                        };
                                                        let _ = tx
                                                            .send(StreamEvent::MessageDelta {
                                                                stop_reason: Some(stop),
                                                                usage: Some(Usage {
                                                                    input_tokens:
                                                                        total_input_tokens,
                                                                    output_tokens:
                                                                        total_output_tokens,
                                                                    ..Default::default()
                                                                }),
                                                            })
                                                            .await;
                                                    }
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                            Err(e) => {
                                let _ = tx
                                    .send(StreamEvent::Error {
                                        message: e.to_string(),
                                    })
                                    .await;
                                return;
                            }
                        }
                    }

                    let _ = tx.send(StreamEvent::MessageStop).await;
                }
                Err(e) => {
                    let _ = tx
                        .send(StreamEvent::Error {
                            message: e.to_string(),
                        })
                        .await;
                }
            }
        });

        Ok(CompletionStream::new(rx))
    }
}

// ─── Multimodal helpers ──────────────────────────────────────────────────────

/// Gemini 3 replaced the token budget with discrete thinking levels, so a
/// `thinkingBudget` of 0 never disabled anything there. Translate the agent's
/// budget into the level the API actually honours. Pro models cannot stop
/// reasoning entirely (`low` is their floor); Flash accepts `minimal`.
fn thinking_level(model: &str, budget: i32) -> &'static str {
    if budget <= 0 {
        return if model.contains("pro") {
            "low"
        } else {
            "minimal"
        };
    }
    match budget {
        b if b <= 2_048 => "low",
        b if b <= 8_192 => "medium",
        _ => "high",
    }
}

/// Build a Gemini `parts` entry for inline or remote media. Gemini accepts
/// images, video, audio, and PDFs the same way: `inlineData` for base64 bytes,
/// or `fileData` with a `fileUri` for remote/Files-API URLs.
fn gemini_media_part(
    mime: Option<&str>,
    data: Option<&str>,
    url: Option<&str>,
) -> Option<serde_json::Value> {
    let mime = mime.unwrap_or("application/octet-stream");
    if let Some(data) = data {
        return Some(serde_json::json!({
            "inlineData": { "mimeType": mime, "data": data },
        }));
    }
    if let Some(url) = url {
        return Some(serde_json::json!({
            "fileData": { "mimeType": mime, "fileUri": url },
        }));
    }
    None
}

// ─── Builder ─────────────────────────────────────────────────────────────────

#[derive(Default)]
pub struct GeminiBuilder {
    api_key: Option<String>,
    base_url: Option<String>,
    model: Option<String>,
    extra_headers: Vec<(String, String)>,
}

impl GeminiBuilder {
    pub fn api_key(mut self, key: impl Into<String>) -> Self {
        self.api_key = Some(key.into());
        self
    }

    pub fn base_url(mut self, url: impl Into<String>) -> Self {
        self.base_url = Some(url.into());
        self
    }

    pub fn model(mut self, model: impl Into<String>) -> Self {
        self.model = Some(model.into());
        self
    }

    /// Adds a header sent with every request.
    pub fn header(mut self, name: impl Into<String>, value: impl Into<String>) -> Self {
        self.extra_headers.push((name.into(), value.into()));
        self
    }

    pub fn build(self) -> Result<Gemini> {
        let api_key = if let Some(key) = self.api_key {
            key
        } else {
            return Err(CerseiError::Auth(
                "No API key provided. Set GOOGLE_API_KEY or GEMINI_API_KEY or use .api_key()"
                    .into(),
            ));
        };

        Ok(Gemini {
            api_key,
            base_url: self.base_url.unwrap_or_else(|| GEMINI_API_BASE.to_string()),
            default_model: self
                .model
                .unwrap_or_else(|| "gemini-3.1-pro-preview".to_string()),
            client: reqwest::Client::new(),
            extra_headers: self.extra_headers,
        })
    }
}

#[cfg(test)]
mod multimodal_tests {
    use super::*;

    #[test]
    fn inline_data_for_base64() {
        let part = gemini_media_part(Some("video/mp4"), Some("QUJD"), None).unwrap();
        assert_eq!(part["inlineData"]["mimeType"], "video/mp4");
        assert_eq!(part["inlineData"]["data"], "QUJD");
    }

    #[test]
    fn file_data_for_url() {
        let part = gemini_media_part(Some("image/png"), None, Some("gs://b/x.png")).unwrap();
        assert_eq!(part["fileData"]["mimeType"], "image/png");
        assert_eq!(part["fileData"]["fileUri"], "gs://b/x.png");
    }

    #[test]
    fn empty_source_yields_nothing() {
        assert!(gemini_media_part(Some("image/png"), None, None).is_none());
    }

    #[test]
    fn thinking_off_maps_to_the_lowest_level_gemini_3_supports() {
        // Flash accepts `minimal`; Pro cannot disable reasoning and bottoms out
        // at `low`, so an explicit zero must not be sent as a budget.
        assert_eq!(thinking_level("gemini-3.8-flash", 0), "minimal");
        assert_eq!(thinking_level("models/gemini-3.1-pro-preview", 0), "low");
        assert_eq!(thinking_level("gemini-3.8-flash", -1), "minimal");
    }

    #[test]
    fn positive_budget_buckets_into_thinking_levels() {
        assert_eq!(thinking_level("gemini-3.8-flash", 1_024), "low");
        assert_eq!(thinking_level("gemini-3.8-flash", 4_096), "medium");
        assert_eq!(thinking_level("gemini-3.8-flash", 32_000), "high");
    }
}
