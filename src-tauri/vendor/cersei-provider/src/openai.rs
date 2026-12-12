//! OpenAI-compatible provider (works with OpenAI, Azure, Ollama, etc.)

use crate::*;
use cersei_types::*;
use futures::StreamExt;
use tokio::sync::mpsc;

const OPENAI_API_BASE: &str = "https://api.openai.com/v1";

pub struct OpenAi {
    auth: Auth,
    base_url: String,
    default_model: String,
    client: reqwest::Client,
    /// Extra headers from the user's provider settings (e.g. a gateway
    /// token). `authorization` is overridden when present here.
    extra_headers: Vec<(String, String)>,
}

impl OpenAi {
    pub fn new(auth: Auth) -> Self {
        let base_url = std::env::var("OPENAI_BASE_URL")
            .ok()
            .filter(|u| !u.is_empty())
            .unwrap_or_else(|| OPENAI_API_BASE.to_string());
        Self {
            auth,
            base_url,
            default_model: "gpt-4o".to_string(),
            client: reqwest::Client::new(),
            extra_headers: Vec::new(),
        }
    }

    pub fn from_env() -> Result<Self> {
        let key = std::env::var("OPENAI_API_KEY")
            .map_err(|_| CerseiError::Auth("OPENAI_API_KEY not set".into()))?;
        Ok(Self::new(Auth::ApiKey(key)))
    }

    pub fn builder() -> OpenAiBuilder {
        OpenAiBuilder::default()
    }
}

#[async_trait::async_trait]
impl Provider for OpenAi {
    fn name(&self) -> &str {
        "openai"
    }

    fn context_window(&self, model: &str) -> u64 {
        match model {
            m if m.contains("gpt-5") => 1_000_000,
            m if m.starts_with("o1") || m.starts_with("o3") => 200_000,
            m if m.contains("gpt-4o") => 128_000,
            m if m.contains("gpt-4-turbo") => 128_000,
            m if m.contains("gpt-4") => 8_192,
            m if m.contains("gpt-3.5") => 16_385,
            _ => 128_000,
        }
    }

    fn capabilities(&self, _model: &str) -> ProviderCapabilities {
        ProviderCapabilities {
            streaming: true,
            tool_use: true,
            vision: true,
            thinking: false,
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

        // Build OpenAI-format messages
        let mut api_messages: Vec<serde_json::Value> = Vec::new();

        if let Some(system) = &request.system {
            api_messages.push(serde_json::json!({
                "role": "system",
                "content": system,
            }));
        }

        for msg in &request.messages {
            match msg.role {
                Role::User => {
                    // Check if this is a tool result message
                    if let MessageContent::Blocks(blocks) = &msg.content {
                        for block in blocks {
                            if let ContentBlock::ToolResult {
                                tool_use_id,
                                content,
                                ..
                            } = block
                            {
                                api_messages.push(serde_json::json!({
                                    "role": "tool",
                                    "tool_call_id": tool_use_id,
                                    "content": content,
                                }));
                            }
                        }
                        // Collect text + multimodal (image/PDF) parts into a
                        // single user message. OpenAI takes content as an array
                        // of typed parts when any non-text media is present.
                        let mut parts: Vec<serde_json::Value> = Vec::new();
                        for block in blocks {
                            match block {
                                ContentBlock::Text { text } => {
                                    parts.push(serde_json::json!({
                                        "type": "text",
                                        "text": text,
                                    }));
                                }
                                ContentBlock::Image { source } => {
                                    if let Some(url) = openai_image_url(source) {
                                        parts.push(serde_json::json!({
                                            "type": "image_url",
                                            "image_url": { "url": url },
                                        }));
                                    }
                                }
                                ContentBlock::Document { source, .. } => {
                                    if let Some(part) = openai_file_part(source) {
                                        parts.push(part);
                                    }
                                }
                                _ => {}
                            }
                        }
                        match parts.as_slice() {
                            [] => {}
                            // A single text part collapses to a plain string for
                            // backward compatibility with text-only callers.
                            [only] if only["type"] == "text" => {
                                api_messages.push(serde_json::json!({
                                    "role": "user",
                                    "content": only["text"].clone(),
                                }));
                            }
                            _ => {
                                api_messages.push(serde_json::json!({
                                    "role": "user",
                                    "content": parts,
                                }));
                            }
                        }
                    } else {
                        api_messages.push(serde_json::json!({
                            "role": "user",
                            "content": msg.get_all_text(),
                        }));
                    }
                }
                Role::Assistant => {
                    // Check for tool_use blocks — serialize as tool_calls
                    if let MessageContent::Blocks(blocks) = &msg.content {
                        let tool_uses: Vec<&ContentBlock> = blocks
                            .iter()
                            .filter(|b| matches!(b, ContentBlock::ToolUse { .. }))
                            .collect();
                        if !tool_uses.is_empty() {
                            let tool_calls: Vec<serde_json::Value> = tool_uses
                                .iter()
                                .map(|b| {
                                    if let ContentBlock::ToolUse { id, name, input } = b {
                                        serde_json::json!({
                                            "id": id,
                                            "type": "function",
                                            "function": {
                                                "name": name,
                                                "arguments": input.to_string(),
                                            }
                                        })
                                    } else {
                                        serde_json::json!({})
                                    }
                                })
                                .collect();

                            let text_content: String = blocks
                                .iter()
                                .filter_map(|b| {
                                    if let ContentBlock::Text { text } = b {
                                        Some(text.as_str())
                                    } else {
                                        None
                                    }
                                })
                                .collect::<Vec<_>>()
                                .join("");

                            let mut asst_msg = serde_json::json!({
                                "role": "assistant",
                                "tool_calls": tool_calls,
                            });
                            if !text_content.is_empty() {
                                asst_msg["content"] = serde_json::json!(text_content);
                            }
                            api_messages.push(asst_msg);
                        } else {
                            api_messages.push(serde_json::json!({
                                "role": "assistant",
                                "content": msg.get_all_text(),
                            }));
                        }
                    } else {
                        api_messages.push(serde_json::json!({
                            "role": "assistant",
                            "content": msg.get_all_text(),
                        }));
                    }
                }
                Role::System => {
                    api_messages.push(serde_json::json!({
                        "role": "system",
                        "content": msg.get_all_text(),
                    }));
                }
            }
        }

        // GPT-5+ and o-series use max_completion_tokens; older models use max_tokens
        let use_new_param =
            model.starts_with("gpt-5") || model.starts_with("o1") || model.starts_with("o3");

        let mut body = if use_new_param {
            serde_json::json!({
                "model": model,
                "messages": api_messages,
                "max_completion_tokens": request.max_tokens,
                "stream": true,
                "stream_options": { "include_usage": true },
            })
        } else {
            serde_json::json!({
                "model": model,
                "messages": api_messages,
                "max_tokens": request.max_tokens,
                "stream": true,
                "stream_options": { "include_usage": true },
            })
        };

        if let Some(temp) = request.temperature {
            body["temperature"] = serde_json::json!(temp);
        }

        // Reasoning effort: provider-agnostic `reasoning_effort` option
        // ("minimal"/"low"/"medium"/"high"), mapped onto the OpenAI request body.
        // Only the o-series / gpt-5 reasoning models accept it.
        if let Some(effort) = reasoning_effort_for(&model, &request.options) {
            body["reasoning_effort"] = serde_json::json!(effort);
        }

        // OpenRouter-family gateways (Kilo, OpenRouter) expose a dedicated
        // `reasoning` object. Without it the agent's thinking toggle was
        // silently dropped and reasoning models kept reasoning.
        if is_openrouter_gateway(&self.base_url) {
            if let Some(budget) = request.options.get::<u32>("thinking_budget") {
                body["reasoning"] = if budget == 0 {
                    serde_json::json!({ "enabled": false })
                } else {
                    serde_json::json!({ "max_tokens": budget })
                };
            }
        }

        if !request.tools.is_empty() {
            let tools: Vec<serde_json::Value> = request
                .tools
                .iter()
                .map(|t| {
                    serde_json::json!({
                        "type": "function",
                        "function": {
                            "name": t.name,
                            "description": t.description,
                            "parameters": t.input_schema,
                        }
                    })
                })
                .collect();
            body["tools"] = serde_json::Value::Array(tools);
        }

        let url = format!("{}/chat/completions", self.base_url);
        let auth_header = match &self.auth {
            Auth::ApiKey(key) | Auth::Bearer(key) => format!("Bearer {}", key),
            Auth::OAuth { token, .. } => format!("Bearer {}", token.access_token),
            Auth::Custom(_) => String::new(),
        };

        let (tx, rx) = mpsc::channel(256);

        let has_auth_override = self
            .extra_headers
            .iter()
            .any(|(name, _)| name.eq_ignore_ascii_case("authorization"));
        let mut request = self.client.post(&url);
        if !has_auth_override {
            request = request.header("authorization", &auth_header);
        }
        for (name, value) in &self.extra_headers {
            request = request.header(name, value);
        }
        let req = request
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
                    let mut text_started = false;
                    // Track tool calls being assembled across chunks
                    // OpenAI sends: tool_calls[i].id, tool_calls[i].function.name (first chunk)
                    //               tool_calls[i].function.arguments (subsequent chunks, accumulated)
                    let mut tool_calls: std::collections::HashMap<usize, (String, String, String)> =
                        std::collections::HashMap::new(); // index -> (id, name, args_json)
                    let mut has_tool_calls = false;
                    // Reasoning arrives before the answer, so it owns block 0 and
                    // pushes the text block to index 1. Gateways disagree on the
                    // field name, so all known shapes are accepted.
                    let mut thinking_started = false;
                    let mut thinking_closed = false;
                    let mut thinking_index: usize = 0;
                    let mut text_index: usize = 0;

                    while let Some(chunk) = stream.next().await {
                        match chunk {
                            Ok(bytes) => {
                                buffer.push_str(&String::from_utf8_lossy(&bytes));
                                while let Some(pos) = buffer.find("\n") {
                                    let line = buffer[..pos].to_string();
                                    buffer = buffer[pos + 1..].to_string();

                                    if let Some(data) = line.strip_prefix("data: ") {
                                        let data = data.trim();
                                        if data == "[DONE]" {
                                            // Thinking occupies block 0, so tool
                                            // blocks start one slot later.
                                            let tool_offset = if thinking_started { 2 } else { 1 };
                                            // Emit accumulated tool calls
                                            for (idx, (id, name, args)) in &tool_calls {
                                                let _ = tx
                                                    .send(StreamEvent::ContentBlockStart {
                                                        index: *idx + tool_offset,
                                                        block_type: "tool_use".into(),
                                                        id: Some(id.clone()),
                                                        name: Some(name.clone()),
                                                    })
                                                    .await;
                                                // Send full args as InputJsonDelta
                                                let _ = tx
                                                    .send(StreamEvent::InputJsonDelta {
                                                        index: *idx + tool_offset,
                                                        partial_json: args.clone(),
                                                    })
                                                    .await;
                                                let _ = tx
                                                    .send(StreamEvent::ContentBlockStop {
                                                        index: *idx + tool_offset,
                                                    })
                                                    .await;
                                            }

                                            if thinking_started && !thinking_closed {
                                                let _ = tx
                                                    .send(StreamEvent::ContentBlockStop {
                                                        index: thinking_index,
                                                    })
                                                    .await;
                                            }

                                            if text_started {
                                                let _ = tx
                                                    .send(StreamEvent::ContentBlockStop {
                                                        index: text_index,
                                                    })
                                                    .await;
                                            }

                                            let stop = if has_tool_calls {
                                                StopReason::ToolUse
                                            } else {
                                                StopReason::EndTurn
                                            };

                                            // Extract usage if available
                                            let _ = tx
                                                .send(StreamEvent::MessageDelta {
                                                    stop_reason: Some(stop),
                                                    usage: None,
                                                })
                                                .await;
                                            let _ = tx.send(StreamEvent::MessageStop).await;
                                            return;
                                        }

                                        if let Ok(json) =
                                            serde_json::from_str::<serde_json::Value>(data)
                                        {
                                            let delta = &json["choices"][0]["delta"];
                                            let finish_reason =
                                                json["choices"][0]["finish_reason"].as_str();

                                            // Reasoning / thinking deltas. Gateways
                                            // expose them under different keys:
                                            // `reasoning_content` (DeepSeek and
                                            // several OpenAI-compatible servers),
                                            // `reasoning` (OpenRouter, vLLM) and
                                            // `reasoning_details` (OpenRouter's
                                            // structured form).
                                            let mut reasoning = String::new();
                                            if let Some(text) =
                                                delta["reasoning_content"].as_str()
                                            {
                                                reasoning.push_str(text);
                                            } else if let Some(text) =
                                                delta["reasoning"].as_str()
                                            {
                                                reasoning.push_str(text);
                                            } else if let Some(details) =
                                                delta["reasoning_details"].as_array()
                                            {
                                                for detail in details {
                                                    if let Some(text) =
                                                        detail["text"].as_str()
                                                    {
                                                        reasoning.push_str(text);
                                                    }
                                                }
                                            }

                                            if !reasoning.is_empty() {
                                                if !thinking_started {
                                                    thinking_started = true;
                                                    // Reasoning normally comes
                                                    // first; if a gateway sends it
                                                    // after text, keep both.
                                                    thinking_index =
                                                        if text_started { 1 } else { 0 };
                                                    if !text_started {
                                                        text_index = 1;
                                                    }
                                                    let _ = tx
                                                        .send(StreamEvent::ContentBlockStart {
                                                            index: thinking_index,
                                                            block_type: "thinking".into(),
                                                            id: None,
                                                            name: None,
                                                        })
                                                        .await;
                                                }
                                                let _ = tx
                                                    .send(StreamEvent::ThinkingDelta {
                                                        index: thinking_index,
                                                        thinking: reasoning,
                                                    })
                                                    .await;
                                            }

                                            // Text content
                                            if let Some(text) = delta["content"].as_str() {
                                                if !text_started {
                                                    text_started = true;
                                                    if thinking_started && !thinking_closed {
                                                        thinking_closed = true;
                                                        let _ = tx
                                                            .send(StreamEvent::ContentBlockStop {
                                                                index: thinking_index,
                                                            })
                                                            .await;
                                                    }
                                                    let _ = tx
                                                        .send(StreamEvent::ContentBlockStart {
                                                            index: text_index,
                                                            block_type: "text".into(),
                                                            id: None,
                                                            name: None,
                                                        })
                                                        .await;
                                                }
                                                let _ = tx
                                                    .send(StreamEvent::TextDelta {
                                                        index: text_index,
                                                        text: text.to_string(),
                                                    })
                                                    .await;
                                            }

                                            // Tool calls (accumulated across chunks)
                                            if let Some(tc_array) = delta["tool_calls"].as_array() {
                                                has_tool_calls = true;
                                                for tc in tc_array {
                                                    let idx =
                                                        tc["index"].as_u64().unwrap_or(0) as usize;
                                                    let entry = tool_calls
                                                        .entry(idx)
                                                        .or_insert_with(|| {
                                                            (
                                                                String::new(),
                                                                String::new(),
                                                                String::new(),
                                                            )
                                                        });

                                                    // First chunk has id and function.name
                                                    if let Some(id) = tc["id"].as_str() {
                                                        entry.0 = id.to_string();
                                                    }
                                                    if let Some(name) =
                                                        tc["function"]["name"].as_str()
                                                    {
                                                        entry.1 = name.to_string();
                                                    }
                                                    // Arguments accumulate across chunks
                                                    if let Some(args) =
                                                        tc["function"]["arguments"].as_str()
                                                    {
                                                        entry.2.push_str(args);
                                                    }
                                                }
                                            }

                                            // Usage from the final chunk
                                            if let Some(usage) = json["usage"].as_object() {
                                                let input_tokens = usage
                                                    .get("prompt_tokens")
                                                    .and_then(|v| v.as_u64())
                                                    .unwrap_or(0);
                                                let output_tokens = usage
                                                    .get("completion_tokens")
                                                    .and_then(|v| v.as_u64())
                                                    .unwrap_or(0);
                                                let _ = tx
                                                    .send(StreamEvent::MessageDelta {
                                                        stop_reason: finish_reason.and_then(|r| {
                                                            match r {
                                                                "stop" => Some(StopReason::EndTurn),
                                                                "tool_calls" => {
                                                                    Some(StopReason::ToolUse)
                                                                }
                                                                "length" => {
                                                                    Some(StopReason::MaxTokens)
                                                                }
                                                                _ => None,
                                                            }
                                                        }),
                                                        usage: Some(Usage {
                                                            input_tokens,
                                                            output_tokens,
                                                            ..Default::default()
                                                        }),
                                                    })
                                                    .await;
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

/// Convert an [`ImageSource`] to the `image_url.url` string OpenAI expects.
/// Base64 sources become `data:` URLs; remote URL sources pass through. Returns
/// `None` for non-image media (e.g. video), which the Chat Completions API can't
/// accept, so it's dropped rather than rejected by the server.
fn openai_image_url(source: &ImageSource) -> Option<String> {
    if let Some(mt) = &source.media_type {
        if !mt.starts_with("image/") {
            return None;
        }
    }
    if let Some(url) = &source.url {
        return Some(url.clone());
    }
    let data = source.data.as_ref()?;
    let mt = source.media_type.as_deref().unwrap_or("image/png");
    Some(format!("data:{mt};base64,{data}"))
}

/// Convert a [`DocumentSource`] to an OpenAI `file` content part. Only base64
/// data is supported (sent as a `file_data` data URL); URL-only documents are
/// dropped since Chat Completions has no remote-file fetch.
fn openai_file_part(source: &DocumentSource) -> Option<serde_json::Value> {
    let data = source.data.as_ref()?;
    let mt = source.media_type.as_deref().unwrap_or("application/pdf");
    Some(serde_json::json!({
        "type": "file",
        "file": { "file_data": format!("data:{mt};base64,{data}") },
    }))
}

/// Gateways built on OpenRouter's schema accept a `reasoning` object, which is
/// the only way to turn reasoning on/off for the models they serve.
fn is_openrouter_gateway(base_url: &str) -> bool {
    let base = base_url.to_ascii_lowercase();
    base.contains("openrouter") || base.contains("kilo.ai")
}

/// Resolve the OpenAI `reasoning_effort` request field from the provider-agnostic
/// `reasoning_effort` option, gated to models that accept it (o-series / gpt-5).
/// Returns `None` (omit the field) for non-reasoning models or when unset.
fn reasoning_effort_for(model: &str, options: &ProviderOptions) -> Option<String> {
    let reasoning_model =
        model.starts_with("gpt-5") || model.starts_with("o1") || model.starts_with("o3");
    if !reasoning_model {
        return None;
    }
    // The agent's thinking toggle wins: budget 0 means "reason as little as
    // the model allows". GPT-5 accepts `minimal`; o-series bottoms out at `low`.
    if options.get::<u32>("thinking_budget") == Some(0) {
        return Some(if model.starts_with("gpt-5") {
            "minimal".to_string()
        } else {
            "low".to_string()
        });
    }
    options.get::<String>("reasoning_effort")
}

// ─── Builder ─────────────────────────────────────────────────────────────────

#[derive(Default)]
pub struct OpenAiBuilder {
    api_key: Option<String>,
    base_url: Option<String>,
    model: Option<String>,
    extra_headers: Vec<(String, String)>,
}

impl OpenAiBuilder {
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

    /// Adds a header sent with every request, e.g. a gateway/router token.
    pub fn header(mut self, name: impl Into<String>, value: impl Into<String>) -> Self {
        self.extra_headers.push((name.into(), value.into()));
        self
    }

    pub fn build(self) -> Result<OpenAi> {
        let auth = if let Some(key) = self.api_key {
            Auth::ApiKey(key)
        } else {
            return Err(CerseiError::Auth(
                "No API key provided. Set OPENAI_API_KEY or use .api_key()".into(),
            ));
        };

        Ok(OpenAi {
            auth,
            base_url: self.base_url.unwrap_or_else(|| OPENAI_API_BASE.to_string()),
            default_model: self.model.unwrap_or_else(|| "gpt-4o".to_string()),
            client: reqwest::Client::new(),
            extra_headers: self.extra_headers,
        })
    }
}

#[cfg(test)]
mod multimodal_tests {
    use super::*;

    #[test]
    fn base64_image_becomes_data_url() {
        let block = ContentBlock::image_base64("image/png", "QUJD");
        let ContentBlock::Image { source } = block else {
            panic!("expected image");
        };
        assert_eq!(
            openai_image_url(&source).as_deref(),
            Some("data:image/png;base64,QUJD")
        );
    }

    #[test]
    fn remote_image_url_passes_through() {
        let block = ContentBlock::image_url("https://x/y.jpg");
        let ContentBlock::Image { source } = block else {
            panic!("expected image");
        };
        assert_eq!(openai_image_url(&source).as_deref(), Some("https://x/y.jpg"));
    }

    #[test]
    fn video_is_dropped_for_openai() {
        let block = ContentBlock::image_bytes("video/mp4", b"data");
        let ContentBlock::Image { source } = block else {
            panic!("expected image");
        };
        assert_eq!(openai_image_url(&source), None);
    }

    #[test]
    fn pdf_becomes_file_part() {
        let block = ContentBlock::document_base64("application/pdf", "UERG");
        let ContentBlock::Document { source, .. } = block else {
            panic!("expected document");
        };
        let part = openai_file_part(&source).unwrap();
        assert_eq!(part["type"], "file");
        assert_eq!(part["file"]["file_data"], "data:application/pdf;base64,UERG");
    }

    #[test]
    fn thinking_budget_zero_lowers_reasoning_effort() {
        let mut opts = ProviderOptions::default();
        opts.set("thinking_budget", 0u32);

        assert_eq!(
            reasoning_effort_for("gpt-5.3", &opts).as_deref(),
            Some("minimal")
        );
        assert_eq!(reasoning_effort_for("o3-mini", &opts).as_deref(), Some("low"));
        assert_eq!(reasoning_effort_for("gpt-4o", &opts), None);
    }

    #[test]
    fn reasoning_effort_only_on_reasoning_models_when_set() {
        let mut opts = ProviderOptions::default();
        opts.set("reasoning_effort", "high");

        // Reasoning models map the option through...
        assert_eq!(reasoning_effort_for("gpt-5.3", &opts).as_deref(), Some("high"));
        assert_eq!(reasoning_effort_for("o3-mini", &opts).as_deref(), Some("high"));
        // ...non-reasoning models omit it...
        assert_eq!(reasoning_effort_for("gpt-4o", &opts), None);
        // ...and an unset option omits it even on reasoning models.
        assert_eq!(reasoning_effort_for("gpt-5.3", &ProviderOptions::default()), None);
    }

    #[test]
    fn detects_openrouter_family_gateways() {
        assert!(is_openrouter_gateway("https://openrouter.ai/api/v1"));
        assert!(is_openrouter_gateway("https://api.kilo.ai/api/openrouter"));
        assert!(!is_openrouter_gateway("https://api.openai.com/v1"));
        assert!(!is_openrouter_gateway("http://localhost:11434/v1"));
    }
}
