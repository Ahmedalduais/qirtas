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

        // Z.ai/Zhipu GLM endpoints speak their own thinking dialect: an
        // explicit `thinking` object plus `reasoning_effort`, and they
        // expect `reasoning_content` echoed back in assistant history.
        let zai_gateway = is_zai_gateway(&self.base_url, &model);

        // Image models do not speak chat completions: they take a prompt and
        // return pixels (URLs or base64). Route them to the images endpoints
        // and surface the result as markdown image text, which the chat UI
        // renders inline — so the picture appears in the conversation exactly
        // where a text answer would.
        if is_image_model(&model) {
            let (prompt, image_refs) = image_prompt_from(&request.messages);
            let (tx, rx) = mpsc::channel(64);
            let client = self.client.clone();
            let extra_headers = self.extra_headers.clone();
            let root = image_api_root(&self.base_url);
            let auth_header = match &self.auth {
                Auth::ApiKey(key) | Auth::Bearer(key) => format!("Bearer {}", key),
                Auth::OAuth { token, .. } => format!("Bearer {}", token.access_token),
                Auth::Custom(_) => String::new(),
            };
            tokio::spawn(async move {
                if prompt.trim().is_empty() {
                    let _ = tx
                        .send(StreamEvent::Error {
                            message: "Image generation needs a prompt: describe the picture you want."
                                .into(),
                        })
                        .await;
                    return;
                }
                let _ = tx
                    .send(StreamEvent::MessageStart {
                        id: String::new(),
                        model: model.clone(),
                    })
                    .await;
                match generate_image_srcs(
                    &client,
                    &auth_header,
                    &extra_headers,
                    &root,
                    &model,
                    &prompt,
                    &image_refs,
                    &tx,
                )
                .await
                {
                    Ok(srcs) if !srcs.is_empty() => {
                        let alt = image_alt_text(&prompt);
                        let mut text = String::new();
                        for src in &srcs {
                            text.push_str(&format!("![{alt}]({src})\n\n"));
                        }
                        let _ = tx
                            .send(StreamEvent::ContentBlockStart {
                                index: 0,
                                block_type: "text".into(),
                                id: None,
                                name: None,
                            })
                            .await;
                        let _ = tx
                            .send(StreamEvent::TextDelta { index: 0, text })
                            .await;
                        let _ = tx
                            .send(StreamEvent::ContentBlockStop { index: 0 })
                            .await;
                        let _ = tx
                            .send(StreamEvent::MessageDelta {
                                stop_reason: Some(StopReason::EndTurn),
                                usage: None,
                            })
                            .await;
                        let _ = tx.send(StreamEvent::MessageStop).await;
                    }
                    Ok(_) => {
                        let _ = tx
                            .send(StreamEvent::Error {
                                message: "Image provider returned no image data.".into(),
                            })
                            .await;
                    }
                    Err(message) => {
                        let _ = tx.send(StreamEvent::Error { message }).await;
                    }
                }
            });
            return Ok(CompletionStream::new(rx));
        }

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
                            // Z.ai preserved thinking: the endpoint expects
                            // the previous turn's reasoning returned verbatim.
                            if zai_gateway {
                                let reasoning = thinking_text(blocks);
                                if !reasoning.is_empty() {
                                    asst_msg["reasoning_content"] =
                                        serde_json::json!(reasoning);
                                }
                            }
                            api_messages.push(asst_msg);
                        } else {
                            let mut asst_msg = serde_json::json!({
                                "role": "assistant",
                                "content": msg.get_all_text(),
                            });
                            if zai_gateway {
                                let reasoning = thinking_text(blocks);
                                if !reasoning.is_empty() {
                                    asst_msg["reasoning_content"] =
                                        serde_json::json!(reasoning);
                                }
                            }
                            api_messages.push(asst_msg);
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

        // Z.ai GLM dialects: thinking must be enabled explicitly or the
        // server may skip reasoning entirely (hybrid models) and never
        // stream `reasoning_content` — which is why GLM thinking showed
        // in OpenCode (it sends this object) but not here. Depth rides on
        // `reasoning_effort` (GLM-5.2+); `clear_thinking: false` preserves
        // prior reasoning so history sent above stays coherent. Forced-
        // thinking models (GLM-5.3/5.4) cannot be disabled, so `off`
        // collapses to the lowest supported effort instead of an error.
        if zai_gateway {
            let forced = zai_forced_thinking(&model);
            match effort_level_for(&request.options).as_deref() {
                Some("off" | "none") if !forced => {
                    body["thinking"] =
                        serde_json::json!({ "type": "disabled", "clear_thinking": false });
                    if let Some(effort) = zai_reasoning_effort_for(&model, "off") {
                        body["reasoning_effort"] = serde_json::json!(effort);
                    }
                }
                Some(level) => {
                    body["thinking"] =
                        serde_json::json!({ "type": "enabled", "clear_thinking": false });
                    let mapped = if forced && level == "off" { "low" } else { level };
                    if let Some(effort) = zai_reasoning_effort_for(&model, mapped) {
                        body["reasoning_effort"] = serde_json::json!(effort);
                    }
                }
                None => {
                    body["thinking"] =
                        serde_json::json!({ "type": "enabled", "clear_thinking": false });
                }
            }
        } else if let Some(effort) = reasoning_effort_for(&model, &request.options) {
            // Reasoning effort: provider-agnostic `reasoning_effort` option
            // ("minimal"/"low"/"medium"/"high"), mapped onto the OpenAI request body.
            // Only the o-series / gpt-5 reasoning models accept it.
            body["reasoning_effort"] = serde_json::json!(effort);
        }

        // OpenRouter-family gateways (Kilo, OpenRouter) expose a dedicated
        // `reasoning` object. Without it the agent's thinking toggle was
        // silently dropped and reasoning models kept reasoning. Prefer the
        // named effort (OpenRouter accepts low/medium/high/xhigh); fall back
        // to the token budget for older callers.
        if is_openrouter_gateway(&self.base_url) {
            match effort_level_for(&request.options).as_deref() {
                Some("off") => {
                    body["reasoning"] = serde_json::json!({ "enabled": false });
                }
                Some("max") => {
                    body["reasoning"] = serde_json::json!({ "effort": "xhigh" });
                }
                Some(level) => {
                    body["reasoning"] = serde_json::json!({ "effort": level });
                }
                None => {
                    if let Some(budget) = request.options.get::<u32>("thinking_budget") {
                        body["reasoning"] = if budget == 0 {
                            serde_json::json!({ "enabled": false })
                        } else {
                            serde_json::json!({ "max_tokens": budget })
                        };
                    }
                }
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

                                    // Gateways differ on the space after
                                    // `data:`; accept both forms.
                                    if let Some(data) =
                                        line.trim_start().strip_prefix("data:")
                                    {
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
                                            } else if let Some(text) = delta["reasoning"]["text"]
                                                .as_str()
                                                .or_else(|| delta["reasoning"]["content"].as_str())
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
                                            } else if let Some(text) =
                                                delta["thinking"].as_str()
                                            {
                                                reasoning.push_str(text);
                                            } else if let Some(text) =
                                                delta["reasoning_text"].as_str()
                                            {
                                                reasoning.push_str(text);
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

/// Short model id lowercased, without any vendor prefix (`z-ai/glm-5.2`
/// → `glm-5.2`).
fn short_model_id(model: &str) -> String {
    let m = model.to_ascii_lowercase();
    m.rsplit('/').next().unwrap_or(&m).to_string()
}

/// Whether this endpoint is a Z.ai/Zhipu GLM endpoint. Host match first
/// (standard and coding-plan bases both live under `api.z.ai`, the legacy
/// platform under `bigmodel.cn`); otherwise any GLM model served outside
/// the OpenRouter-family gateways, which use their `reasoning` object.
fn is_zai_gateway(base_url: &str, model: &str) -> bool {
    let base = base_url.to_ascii_lowercase();
    if base.contains("z.ai") || base.contains("bigmodel.cn") || base.contains("zhipu") {
        return true;
    }
    if is_openrouter_gateway(base_url) {
        return false;
    }
    short_model_id(model).starts_with("glm-")
}

/// `(major, minor)` parsed from a GLM id (`glm-5.2-flashx` → `(5, 2)`),
/// or `None` for non-GLM models.
fn glm_version(model: &str) -> Option<(u32, u32)> {
    let short = short_model_id(model);
    let rest = short.strip_prefix("glm-")?;
    let mut parts = rest.split('.');
    let major: u32 = parts.next()?.chars().take_while(|c| c.is_ascii_digit()).collect::<String>().parse().ok()?;
    let minor: u32 = parts
        .next()
        .map(|s| s.chars().take_while(|c| c.is_ascii_digit()).collect::<String>())
        .unwrap_or_default()
        .parse()
        .unwrap_or(0);
    Some((major, minor))
}

/// GLM-5.3/5.4 series: thinking is forced on by the server and cannot be
/// disabled (`reasoning_effort` only accepts low/high/max there).
fn zai_forced_thinking(model: &str) -> bool {
    matches!(glm_version(model), Some((5, 3) | (5, 4)))
}

/// Map our named level onto Z.ai's `reasoning_effort` enum. Only
/// GLM-5.2+ documents the parameter, so older models return `None`
/// (their `thinking` object alone carries the on/off switch). GLM-5.3/
/// 5.4 accept only low/high/max, so `medium` rounds up to `high` there.
fn zai_reasoning_effort_for(model: &str, level: &str) -> Option<String> {
    let version = glm_version(model)?;
    if version < (5, 2) {
        return None;
    }
    let effort = match level {
        "off" | "none" => "none",
        "max" | "maximum" | "xhigh" => "max",
        "high" => "high",
        "medium" => {
            if matches!(version, (5, 3) | (5, 4)) {
                "high"
            } else {
                "medium"
            }
        }
        "low" | "minimal" | "min" => "low",
        other => return Some(other.to_string()),
    };
    Some(effort.to_string())
}

/// Concatenated thinking text from a message's blocks, in order. Used to
/// echo `reasoning_content` back to Z.ai in assistant history.
fn thinking_text(blocks: &[ContentBlock]) -> String {
    blocks
        .iter()
        .filter_map(|b| {
            if let ContentBlock::Thinking { thinking, .. } = b {
                Some(thinking.as_str())
            } else {
                None
            }
        })
        .collect::<Vec<_>>()
        .join("")
}

// ─── Image generation ────────────────────────────────────────────────────────

/// Whether a model id belongs to an image-generation family. Gateways prefix
/// vendor segments (`z-ai/zai-image`), so judge the short id. Chat models
/// never contain "image", and the known text-to-image families are listed
/// explicitly for ids that do not spell it out (DALL·E, Imagen, Flux…).
fn is_image_model(model: &str) -> bool {
    let short = short_model_id(model);
    short.contains("image")
        || short.starts_with("dall-e")
        || short.starts_with("imagen")
        || short.starts_with("flux")
        || short.starts_with("sdxl")
        || short.contains("stable-diffusion")
        || short.contains("seedream")
        || short.contains("cogview")
}

/// Root for the images endpoints, derived from the chat base URL. The Z.ai
/// bridge serves chat under `/api/agent/v1` but images under `/api/v1`
/// (`POST /api/v1/images/jobs`), so that one known layout maps across;
/// everywhere else the images endpoints sit beside `chat/completions`.
fn image_api_root(base_url: &str) -> String {
    let trimmed = base_url.trim().trim_end_matches('/');
    if let Some(idx) = trimmed.find("/api/agent/v1") {
        format!("{}/api/v1", &trimmed[..idx])
    } else {
        trimmed.to_string()
    }
}

/// Prompt text (last user message) plus any attached reference images as
/// URLs the images endpoints accept.
fn image_prompt_from(messages: &[Message]) -> (String, Vec<String>) {
    for msg in messages.iter().rev() {
        if msg.role != Role::User {
            continue;
        }
        match &msg.content {
            MessageContent::Text(text) => return (text.clone(), Vec::new()),
            MessageContent::Blocks(blocks) => {
                let mut text = String::new();
                let mut refs = Vec::new();
                for block in blocks {
                    match block {
                        ContentBlock::Text { text: t } => {
                            if !text.is_empty() {
                                text.push('\n');
                            }
                            text.push_str(t);
                        }
                        ContentBlock::Image { source } => {
                            if let Some(url) = openai_image_url(source) {
                                refs.push(url);
                            }
                        }
                        _ => {}
                    }
                }
                return (text, refs);
            }
        }
    }
    (String::new(), Vec::new())
}

/// MIME type guessed from the first base64 characters (the encoded magic
/// bytes): JPEG starts `/9j/`, PNG `iVBOR`, GIF `R0lG`, WebP `UklGR`. The
/// Z.ai bridge returns JPEG, so hardcoding PNG would mislabel its payloads.
fn b64_image_mime(b64: &str) -> &'static str {
    if b64.starts_with("/9j/") {
        "image/jpeg"
    } else if b64.starts_with("iVBOR") {
        "image/png"
    } else if b64.starts_with("R0lG") {
        "image/gif"
    } else if b64.starts_with("UklGR") {
        "image/webp"
    } else {
        "image/png"
    }
}

/// One image entry from a provider payload: an http(s)/data URL string, or an
/// object carrying `b64_json` / `path` / `url` / `image_url.url`. Preference
/// order matters: inline base64 needs no network at all, and a relative
/// `path` (the Z.ai bridge now returns `/generated-images/...` plus `path`)
/// resolves against the public origin — unlike an absolute `url` the bridge
/// used to build from its internal Host header, which is unreachable.
fn push_image_src(out: &mut Vec<String>, item: &serde_json::Value) {
    let src = if let Some(s) = item.as_str() {
        Some(s.to_string())
    } else if let Some(s) = item["b64_json"].as_str() {
        // Gateways sometimes wrap base64 with newlines/indentation.
        let compact: String = s.chars().filter(|c| !c.is_whitespace()).collect();
        let mime = b64_image_mime(&compact);
        Some(format!("data:{mime};base64,{compact}"))
    } else if let Some(s) = item["path"].as_str() {
        Some(s.to_string())
    } else if let Some(s) = item["url"].as_str() {
        Some(s.to_string())
    } else if let Some(s) = item["image_url"]["url"].as_str() {
        Some(s.to_string())
    } else if let Some(s) = item["image_url"].as_str() {
        Some(s.to_string())
    } else {
        None
    };
    if let Some(src) = src {
        let src = src.trim().to_string();
        // Bare relative paths (`images/abc.png`, no leading slash) are also
        // accepted here and resolved against the images root at fetch time.
        let looks_relative = !src.is_empty()
            && !src.contains(char::is_whitespace)
            && src.contains('/');
        if (src.starts_with("http://")
            || src.starts_with("https://")
            || src.starts_with("data:image/")
            || src.starts_with('/')
            || looks_relative)
            && !out.contains(&src)
        {
            out.push(src);
        }
    }
}

/// Every image source in a generation/job payload, across the shapes the
/// gateways use: OpenAI's `data[]`, OpenRouter jobs' `urls[]`, plus the
/// `images`/`output` variants some bridges emit.
fn image_srcs_from_json(v: &serde_json::Value) -> Vec<String> {
    let mut out = Vec::new();
    for key in ["data", "urls", "images", "output", "results", "files"] {
        if let Some(arr) = v[key].as_array() {
            for item in arr {
                push_image_src(&mut out, item);
            }
        }
    }
    push_image_src(&mut out, &v["url"]);
    push_image_src(&mut out, &v["path"]);
    push_image_src(&mut out, &v["image_url"]);
    push_image_src(&mut out, &v["image"]);
    push_image_src(&mut out, &v["result"]);
    out
}

fn job_status(v: &serde_json::Value) -> Option<String> {
    v["status"]
        .as_str()
        .or_else(|| v["state"].as_str())
        .map(|s| s.to_ascii_lowercase())
}

/// Terminal success spellings across gateways. The Z.ai bridge finishes
/// jobs with `done`; OpenAI-style payloads carry no status at all.
fn is_done_status(status: Option<&str>) -> bool {
    matches!(
        status,
        Some("done" | "completed" | "succeeded" | "success" | "finished")
    )
}

/// Marker prefix for generation-progress notices carried on the thinking
/// channel. The agent runner intercepts services with this prefix and turns
/// them into live status events instead of transcript text, so the chat UI
/// shows "generating… N%" without polluting the answer or the history.
const IMAGE_PROGRESS_PREFIX: &str = "__image_progress__:";

/// Provider-reported completion percent (`progress`/`percentage`/`percent`,
/// as 0–100, a 0–1 fraction, or a numeric string), when the job sends one.
fn job_progress(v: &serde_json::Value) -> Option<u32> {
    for key in ["progress", "percentage", "percent"] {
        let value = &v[key];
        let raw = value
            .as_f64()
            .or_else(|| value.as_str().and_then(|s| s.trim().parse::<f64>().ok()));
        if let Some(raw) = raw {
            let percent = if raw > 0.0 && raw <= 1.0 {
                raw * 100.0
            } else {
                raw
            };
            return Some(percent.round().clamp(0.0, 100.0) as u32);
        }
    }
    None
}

/// Smooth elapsed-based estimate for gateways that report no progress:
/// rises fast at first, then asymptotes below 100% so it never claims
/// completion for work still running.
fn estimated_progress(elapsed_secs: u64) -> u32 {
    let t = elapsed_secs as f64;
    (95.0 * (1.0 - (-t / 50.0).exp()))
        .round()
        .clamp(0.0, 95.0) as u32
}

/// Live generation notice: a `Ping` keeps idle-timeout wrappers from ending
/// the turn while the provider is still working, and the marked thinking
/// delta is converted by the runner into a status event (`image-progress:N`)
/// for the chat UI. It never enters the transcript or the message history.
async fn send_image_progress(tx: &mpsc::Sender<StreamEvent>, percent: u32) {
    let _ = tx.send(StreamEvent::Ping).await;
    let _ = tx
        .send(StreamEvent::ThinkingDelta {
            index: 0,
            thinking: format!("{}{}", IMAGE_PROGRESS_PREFIX, percent.clamp(0, 100)),
        })
        .await;
}

fn sniff_image_mime(bytes: &[u8], content_type: Option<&str>) -> Option<String> {
    if let Some(ct) = content_type {
        let ct = ct.split(';').next().unwrap_or("").trim().to_ascii_lowercase();
        if ct.starts_with("image/") {
            return Some(ct);
        }
    }
    if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        Some("image/png".into())
    } else if bytes.starts_with(b"\xff\xd8\xff") {
        Some("image/jpeg".into())
    } else if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        Some("image/gif".into())
    } else if bytes.len() >= 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        Some("image/webp".into())
    } else if bytes.starts_with(b"BM") {
        Some("image/bmp".into())
    } else if bytes.len() >= 12 && &bytes[4..8] == b"ftyp" && matches!(&bytes[8..12], b"avif" | b"avis" | b"heic" | b"heix" | b"mif1") {
        Some("image/avif".into())
    } else {
        let head = String::from_utf8_lossy(&bytes[..bytes.len().min(512)]).to_ascii_lowercase();
        if head.contains("<svg") {
            Some("image/svg+xml".into())
        } else {
            None
        }
    }
}

/// Diagnostic: the top-level keys (and `data` shape) of a finished image
/// payload, so an unexpected gateway shape is visible in dev-terminal logs.
fn log_image_payload_shape(v: &serde_json::Value) {
    let keys: Vec<&str> = v.as_object().map(|m| m.keys().map(|k| k.as_str()).collect()).unwrap_or_default();
    let data_kind = match &v["data"] {
        serde_json::Value::Array(items) => format!(
            "array[{}] first-keys={:?}",
            items.len(),
            items.first().and_then(|i| i.as_object()).map(|m| m.keys().collect::<Vec<_>>()).unwrap_or_default()
        ),
        serde_json::Value::Null => "absent".to_string(),
        other => format!("other({})", other),
    };
    eprintln!("[image] finished payload keys={keys:?} status={:?} data={data_kind}", v["status"].as_str());
}

/// Log-safe description of a URL for diagnostics: scheme + host + path with
/// the query string dropped (signed URLs carry tokens there).
fn describe_url(url: &str) -> String {
    let without_query = url.split(['?', '#']).next().unwrap_or(url);
    without_query.to_string()
}

/// One download attempt for a finished image. Returns the inlined data URL on
/// success; on failure returns a short diagnostic (status/mime/size/error).
/// `use_auth` toggles the provider credentials: protected bridge files need
/// them, while public CDN links sometimes reject unexpected auth headers.
async fn fetch_image_once(
    client: &reqwest::Client,
    auth_header: &str,
    extra_headers: &[(String, String)],
    url: &str,
    use_auth: bool,
) -> std::result::Result<String, String> {
    use base64::{engine::general_purpose::STANDARD, Engine as _};

    const MAX_INLINE_BYTES: usize = 20 * 1024 * 1024;
    let mut req = client.get(url).header("accept", "image/avif,image/webp,image/png,image/jpeg,*/*;q=0.8");
    if use_auth {
        let has_override = extra_headers
            .iter()
            .any(|(name, _)| name.eq_ignore_ascii_case("authorization"));
        if !has_override && !auth_header.is_empty() {
            req = req.header("authorization", auth_header);
        }
        for (name, value) in extra_headers {
            req = req.header(name, value);
        }
    } else {
        // Keep non-auth headers (e.g. a session cookie the user configured),
        // drop only the authorization credential.
        for (name, value) in extra_headers {
            if !name.eq_ignore_ascii_case("authorization") {
                req = req.header(name, value);
            }
        }
    }
    let resp = req
        .send()
        .await
        .map_err(|e| format!("request failed: {e}"))?;
    let status = resp.status();
    let content_type = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .map(|s| s.to_string());
    let bytes = resp
        .bytes()
        .await
        .map_err(|e| format!("body read failed: {e}"))?;
    if !status.is_success() {
        let preview: String = String::from_utf8_lossy(&bytes[..bytes.len().min(160)])
            .chars()
            .collect();
        return Err(format!(
            "HTTP {} content-type={} body[{}]={:?}",
            status.as_u16(),
            content_type.as_deref().unwrap_or("<none>"),
            bytes.len(),
            preview
        ));
    }
    if bytes.is_empty() || bytes.len() > MAX_INLINE_BYTES {
        return Err(format!(
            "HTTP {} but body is {} bytes (empty or over inline limit)",
            status.as_u16(),
            bytes.len()
        ));
    }
    let mime = sniff_image_mime(&bytes, content_type.as_deref()).ok_or_else(|| {
        let preview: String = String::from_utf8_lossy(&bytes[..bytes.len().min(160)])
            .chars()
            .collect();
        format!(
            "HTTP {} content-type={} but body is not a recognized image ({} bytes): {:?}",
            status.as_u16(),
            content_type.as_deref().unwrap_or("<none>"),
            bytes.len(),
            preview
        )
    })?;
    Ok(format!("data:{};base64,{}", mime, STANDARD.encode(&bytes)))
}

/// Download finished http(s) images server-side (with the provider's auth,
/// which the chat webview does not send) and inline them as data URLs, so the
/// picture renders complete even when the signed/protected URL would 403 or
/// stall in the UI. Relative sources resolve against the images root.
/// Attempts run with credentials first, then anonymously for public CDN
/// links. Every attempt's outcome is logged to the terminal (stderr) so a
/// still-broken image is diagnosable from `pnpm tauri dev` output; the
/// original source is kept only as a last resort.
async fn materialize_image_srcs(
    client: &reqwest::Client,
    auth_header: &str,
    extra_headers: &[(String, String)],
    root: &str,
    srcs: &[String],
) -> Vec<String> {
    let mut out = Vec::with_capacity(srcs.len());
    for src in srcs {
        if src.starts_with("data:image/") {
            eprintln!(
                "[image] source already inline ({} chars)",
                src.len()
            );
            out.push(src.clone());
            continue;
        }
        let url = resolve_image_url(src, root);
        let mut last_err = String::new();
        let mut inlined = None;
        for use_auth in [true, false] {
            match fetch_image_once(client, auth_header, extra_headers, &url, use_auth).await {
                Ok(data_url) => {
                    eprintln!(
                        "[image] fetched {} (auth={}) -> inline {} chars",
                        describe_url(&url),
                        use_auth,
                        data_url.len()
                    );
                    inlined = Some(data_url);
                    break;
                }
                Err(err) => {
                    eprintln!(
                        "[image] fetch {} (auth={}) failed: {}",
                        describe_url(&url),
                        use_auth,
                        err
                    );
                    last_err = err;
                }
            }
        }
        if inlined.is_none() {
            eprintln!(
                "[image] WARNING: could not inline {}; falling back to raw URL. Last error: {}",
                describe_url(&url),
                last_err
            );
        }
        out.push(inlined.unwrap_or(url));
    }
    out
}

fn job_id_of(v: &serde_json::Value) -> Option<String> {
    ["id", "job_id", "generation_id"]
        .iter()
        .find_map(|k| v[*k].as_str())
        .map(|s| s.to_string())
}

fn job_error_of(v: &serde_json::Value) -> String {
    if let Some(s) = v["error"].as_str() {
        return s.to_string();
    }
    if let Some(s) = v["error"]["message"].as_str() {
        return s.to_string();
    }
    if let Some(s) = v["message"].as_str() {
        return s.to_string();
    }
    "Image generation job failed.".to_string()
}

/// Resolve a job's polling address: absolute URLs pass through, root-relative
/// paths join onto the images root's origin, bare ids/paths append to the
/// jobs collection URL.
fn resolve_poll_url(polling: &str, jobs_url: &str) -> String {
    if polling.starts_with("http://") || polling.starts_with("https://") {
        return polling.to_string();
    }
    if let Some(rest) = polling.strip_prefix('/') {
        if let Some(scheme_end) = jobs_url.find("://") {
            let host_start = scheme_end + 3;
            let origin_end = jobs_url[host_start..]
                .find('/')
                .map(|i| host_start + i)
                .unwrap_or(jobs_url.len());
            return format!("{}{}", &jobs_url[..origin_end], polling);
        }
        let _ = rest;
        return polling.to_string();
    }
    format!("{}/{}", jobs_url.trim_end_matches('/'), polling)
}

/// `scheme://host[:port]` prefix of a URL, when it has one.
fn url_origin(url: &str) -> Option<String> {
    let scheme_end = url.find("://")?;
    let host_start = scheme_end + 3;
    let origin_end = url[host_start..]
        .find('/')
        .map(|i| host_start + i)
        .unwrap_or(url.len());
    Some(url[..origin_end].to_string())
}

/// Resolve a finished image source against the images root. Absolute and
/// data URLs pass through; root-relative (`/generated-images/img.jpg`, what
/// the Z.ai bridge returns now) and bare relative paths join onto the
/// root's ORIGIN — the files are served from the web root, not under
/// `/api/v1`. (Polling URLs keep using `resolve_poll_url`, whose bare-id
/// case appends to the jobs collection instead.)
fn resolve_image_url(src: &str, root: &str) -> String {
    if src.starts_with("http://") || src.starts_with("https://") || src.starts_with("data:") {
        return src.to_string();
    }
    if let Some(origin) = url_origin(root) {
        if let Some(rest) = src.strip_prefix('/') {
            return format!("{origin}/{rest}");
        }
        return format!("{origin}/{src}");
    }
    format!("{}/{}", root.trim_end_matches('/'), src.trim_start_matches('/'))
}

/// Markdown alt text from the prompt: one line, no brackets, capped length.
fn image_alt_text(prompt: &str) -> String {
    let cleaned: String = prompt
        .chars()
        .map(|c| if c == '[' || c == ']' || c == '\n' || c == '\r' { ' ' } else { c })
        .collect();
    let cleaned = cleaned.trim();
    if cleaned.is_empty() {
        return "generated image".to_string();
    }
    cleaned.chars().take(120).collect()
}

fn image_request(
    client: &reqwest::Client,
    auth_header: &str,
    extra_headers: &[(String, String)],
    method: reqwest::Method,
    url: &str,
) -> reqwest::RequestBuilder {
    let has_auth_override = extra_headers
        .iter()
        .any(|(name, _)| name.eq_ignore_ascii_case("authorization"));
    let mut req = client.request(method, url);
    if !has_auth_override && !auth_header.is_empty() {
        req = req.header("authorization", auth_header);
    }
    for (name, value) in extra_headers {
        req = req.header(name, value);
    }
    req
}

async fn image_post(
    client: &reqwest::Client,
    auth_header: &str,
    extra_headers: &[(String, String)],
    url: &str,
    body: &serde_json::Value,
) -> std::result::Result<(u16, String), String> {
    let resp = image_request(
        client,
        auth_header,
        extra_headers,
        reqwest::Method::POST,
        url,
    )
    .header("content-type", "application/json")
    .json(body)
    .send()
    .await
    .map_err(|e| e.to_string())?;
    let status = resp.status().as_u16();
    let text = resp.text().await.unwrap_or_default();
    Ok((status, text))
}

fn http_error(status: u16, body: &str) -> String {
    format!("HTTP {}: {}", status, body)
}

/// Polling address carried by a job payload (`polling_url` on OpenRouter,
/// `poll_url` on the Z.ai bridge), resolved against the jobs collection URL;
/// falls back to `{jobs}/{id}` when the payload only carries an id.
fn payload_poll_url(job: &serde_json::Value, jobs_url: &str) -> Option<String> {
    job["polling_url"]
        .as_str()
        .or_else(|| job["poll_url"].as_str())
        .or_else(|| job["status_url"].as_str())
        .map(|u| resolve_poll_url(u, jobs_url))
        .or_else(|| {
            job_id_of(job).map(|id| format!("{}/{}", jobs_url.trim_end_matches('/'), id))
        })
}

fn is_failed_status(status: Option<&str>) -> bool {
    matches!(status, Some("failed" | "error" | "cancelled" | "canceled"))
}

/// Poll a job every 2s for up to ~10 minutes (generation routinely takes a
/// minute or more; gateways cancel stale jobs around 15 minutes). Results are
/// accepted only once the job reports a terminal success status (`done`
/// on the Z.ai bridge) — or carries no status at all (OpenAI-style sync
/// payload) — so a still-processing payload can never surface a partial or
/// placeholder image. Progress notices are streamed throughout.
async fn poll_image_job(
    client: &reqwest::Client,
    auth_header: &str,
    extra_headers: &[(String, String)],
    root: &str,
    poll_url: &str,
    tx: &mpsc::Sender<StreamEvent>,
) -> std::result::Result<Vec<String>, String> {
    let started = std::time::Instant::now();
    for _ in 0..300 {
        tokio::time::sleep(std::time::Duration::from_secs(2)).await;
        send_image_progress(tx, estimated_progress(started.elapsed().as_secs())).await;
        let resp = image_request(
            client,
            auth_header,
            extra_headers,
            reqwest::Method::GET,
            poll_url,
        )
        .send()
        .await
        .map_err(|e| e.to_string())?;
        let poll_status = resp.status().as_u16();
        let poll_text = resp.text().await.unwrap_or_default();
        if !(200..300).contains(&poll_status) {
            return Err(http_error(poll_status, &poll_text));
        }
        let Some(current) = serde_json::from_str::<serde_json::Value>(&poll_text).ok() else {
            continue;
        };
        let status = job_status(&current);
        if is_failed_status(status.as_deref()) {
            return Err(job_error_of(&current));
        }
        if let Some(reported) = job_progress(&current) {
            if !is_done_status(status.as_deref()) {
                send_image_progress(tx, reported).await;
            }
        }
        let srcs = image_srcs_from_json(&current);
        if is_done_status(status.as_deref()) {
            log_image_payload_shape(&current);
            if srcs.is_empty() {
                return Err(
                    "Image job completed but returned no image URL or data.".to_string(),
                );
            }
            return Ok(materialize_image_srcs(client, auth_header, extra_headers, root, &srcs).await);
        }
        // Still processing (or unknown status without a terminal marker):
        // keep waiting even if the payload already carries early sources.
        if status.is_none() && !srcs.is_empty() {
            return Ok(materialize_image_srcs(client, auth_header, extra_headers, root, &srcs).await);
        }
    }
    Err("Image generation timed out waiting for the provider job to finish.".to_string())
}

/// Generate image(s) for `model`/`prompt`. Tries the async jobs flow first
/// (`POST {root}/images/jobs`, then poll `GET .../images/jobs/{id}` — the
/// contract the Z.ai bridge and OpenRouter expose); gateways without that
/// route (404/405, incl. HTML 404 pages) fall back to
/// `POST {root}/images/generations`, whose reply may itself be a job to poll
/// (the bridge) or finished pixels (OpenAI-style).
async fn generate_image_srcs(
    client: &reqwest::Client,
    auth_header: &str,
    extra_headers: &[(String, String)],
    root: &str,
    model: &str,
    prompt: &str,
    image_refs: &[String],
    tx: &mpsc::Sender<StreamEvent>,
) -> std::result::Result<Vec<String>, String> {
    send_image_progress(tx, 0).await;
    // Prefer inline base64: the finished payload then carries the pixels in
    // the poll response itself — zero extra fetches, zero DNS/host problems.
    // (The Z.ai bridge builds absolute `url`s from its internal Host header,
    // which broke every download; gateways that ignore `response_format`
    // and still answer with URLs are handled by the fetch/resolve path.)
    let mut body = serde_json::json!({ "model": model, "prompt": prompt, "response_format": "b64_json" });
    if root.contains("space-z.ai") {
        // Bridge extension: reply with absolute URLs on the PUBLIC origin
        // (no `/api/...` suffix) when base64 is not honored.
        if let Some(origin) = url_origin(root) {
            body["base_url"] = serde_json::Value::String(origin);
        }
    }
    if !image_refs.is_empty() {
        body["input_references"] = serde_json::Value::Array(
            image_refs
                .iter()
                .map(|url| serde_json::json!({ "type": "image_url", "image_url": { "url": url } }))
                .collect(),
        );
    }

    let jobs_url = format!("{}/images/jobs", root.trim_end_matches('/'));
    let (status, text) = image_post(client, auth_header, extra_headers, &jobs_url, &body).await?;

    if status == 404 || status == 405 {
        return image_generations_fallback(client, auth_header, extra_headers, root, &body, tx)
            .await;
    }
    if !(200..300).contains(&status) {
        return Err(http_error(status, &text));
    }
    let Some(job) = serde_json::from_str::<serde_json::Value>(&text).ok() else {
        // 2xx but not JSON (a gateway HTML page): try the sync route.
        return image_generations_fallback(client, auth_header, extra_headers, root, &body, tx)
            .await;
    };

    if is_failed_status(job_status(&job).as_deref()) {
        return Err(job_error_of(&job));
    }
    // Some gateways answer a jobs POST with the finished payload already:
    // accept it only when the job is done, or when it carries no status at
    // all (OpenAI-style sync payload). A processing job must be polled to
    // completion even if it already lists early sources.
    let job_status_value = job_status(&job);
    let srcs = image_srcs_from_json(&job);
    if !srcs.is_empty() && (job_status_value.is_none() || is_done_status(job_status_value.as_deref())) {
        return Ok(materialize_image_srcs(client, auth_header, extra_headers, root, &srcs).await);
    }
    if is_done_status(job_status_value.as_deref()) {
        return Err("Image job completed but returned no image URL or data.".to_string());
    }

    let Some(poll_url) = payload_poll_url(&job, &jobs_url) else {
        // No way to poll and no outputs: treat the reply as a sync result.
        return image_generations_fallback(client, auth_header, extra_headers, root, &body, tx)
            .await;
    };

    poll_image_job(client, auth_header, extra_headers, root, &poll_url, tx).await
}

async fn image_generations_fallback(
    client: &reqwest::Client,
    auth_header: &str,
    extra_headers: &[(String, String)],
    root: &str,
    body: &serde_json::Value,
    tx: &mpsc::Sender<StreamEvent>,
) -> std::result::Result<Vec<String>, String> {
    let url = format!("{}/images/generations", root.trim_end_matches('/'));
    let (status, text) = image_post(client, auth_header, extra_headers, &url, body).await?;
    if !(200..300).contains(&status) {
        return Err(http_error(status, &text));
    }
    let parsed: serde_json::Value = serde_json::from_str(&text)
        .map_err(|_| format!("HTTP {}: {}", status, text))?;
    if is_failed_status(job_status(&parsed).as_deref()) {
        return Err(job_error_of(&parsed));
    }
    let parsed_status = job_status(&parsed);
    let srcs = image_srcs_from_json(&parsed);
    if !srcs.is_empty() && (parsed_status.is_none() || is_done_status(parsed_status.as_deref())) {
        log_image_payload_shape(&parsed);
        return Ok(materialize_image_srcs(client, auth_header, extra_headers, root, &srcs).await);
    }
    if is_done_status(parsed_status.as_deref()) {
        return Err(format!(
            "Image provider returned no image data: {}",
            text
        ));
    }
    // The Z.ai bridge creates the job from this very endpoint and answers
    // 202-style with `{id, object: "image_job", status: "processing",
    // poll_url}` instead of pixels: follow the poll URL until the job
    // completes (`status: "done"`, OpenAI-style payload) with its images.
    let jobs_url = format!("{}/images/jobs", root.trim_end_matches('/'));
    if let Some(poll_url) = payload_poll_url(&parsed, &jobs_url) {
        return poll_image_job(client, auth_header, extra_headers, root, &poll_url, tx).await;
    }
    Err(format!(
        "Image provider returned no image data: {}",
        text
    ))
}

/// Normalised thinking level (`off`/`low`/`medium`/`high`/`max`) from the
/// provider-agnostic options, however the caller expressed it: an explicit
/// `thinking_level`, a `reasoning_effort` string, or a token budget.
fn effort_level_for(options: &ProviderOptions) -> Option<String> {
    if let Some(level) = options.get::<String>("thinking_level") {
        return Some(level.to_ascii_lowercase());
    }
    if let Some(effort) = options.get::<String>("reasoning_effort") {
        let effort = effort.to_ascii_lowercase();
        return Some(if effort == "minimal" { "low".to_string() } else { effort });
    }
    options.get::<u32>("thinking_budget").map(|budget| {
        match budget {
            0 => "off",
            b if b <= 2048 => "low",
            b if b <= 6144 => "medium",
            b if b <= 16384 => "high",
            _ => "max",
        }
        .to_string()
    })
}

/// Whether a model id looks like a reasoning model on ANY OpenAI-compatible
/// endpoint, not just OpenAI itself. The same model thinks in other clients
/// (OpenCode and friends) because they send `reasoning_effort` to these
/// families; gating to gpt-5/o-series alone dropped the setting on Grok,
/// DeepSeek-R1, QwQ and friends served by custom/gateway endpoints.
fn looks_like_reasoning_model(model: &str) -> bool {
    let m = model.to_ascii_lowercase();
    // Gateway ids are often vendor-prefixed (`openai/gpt-5`, `x-ai/grok-4`);
    // judge the family segment, not just the whole string.
    let short = m.rsplit('/').next().unwrap_or(&m);
    short.starts_with("gpt-5")
        || short.starts_with("glm-")
        || short.starts_with("o1")
        || short.starts_with("o3")
        || short.starts_with("o4")
        || m.contains("gpt-oss")
        || m.contains("grok-4")
        || m.contains("grok-3-mini")
        || m.contains("deepseek-r1")
        || m.contains("deepseek-reasoner")
        || m.contains("qwq")
        || m.contains("qwen3")
        || m.contains("reason")
        || m.contains("thinking")
        || m.contains("-r1")
        || m.contains("r1-")
}

/// Resolve the OpenAI `reasoning_effort` request field, gated to
/// reasoning-capable models (non-reasoning models reject the field).
/// Returns `None` (omit the field) for other models or when unset.
fn reasoning_effort_for(model: &str, options: &ProviderOptions) -> Option<String> {
    if !looks_like_reasoning_model(model) {
        return None;
    }
    // The agent's thinking level wins: `off` means "reason as little as the
    // model allows". GPT-5 accepts `minimal`; o-series bottoms out at `low`.
    // `max` maps to `high` here: the direct OpenAI schema tops out at `high`
    // (OpenRouter gateways get `xhigh` via the `reasoning` object above).
    match effort_level_for(options)?.as_str() {
        "off" => Some(
            if model.to_ascii_lowercase().contains("gpt-5") {
                "minimal".to_string()
            } else {
                "low".to_string()
            },
        ),
        "max" => Some("high".to_string()),
        level => Some(level.to_string()),
    }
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
    fn detects_zai_gateways() {
        assert!(is_zai_gateway("https://api.z.ai/api/paas/v4", "glm-4.7"));
        assert!(is_zai_gateway("https://api.z.ai/api/coding/paas/v4", "glm-5.2"));
        assert!(is_zai_gateway("https://open.bigmodel.cn/api/paas/v4", "glm-4.6"));
        // GLM served elsewhere (custom proxy) still gets the Z.ai dialect...
        assert!(is_zai_gateway("https://proxy.example.com/v1", "glm-5.4"));
        assert!(is_zai_gateway("https://proxy.example.com/v1", "z-ai/glm-5.2"));
        // ...but OpenRouter-family gateways keep their `reasoning` object.
        assert!(!is_zai_gateway("https://openrouter.ai/api/v1", "z-ai/glm-5.2"));
        assert!(!is_zai_gateway("https://api.openai.com/v1", "gpt-5.3"));
    }

    #[test]
    fn zai_reasoning_effort_mapping() {
        assert_eq!(zai_reasoning_effort_for("glm-5.4", "max").as_deref(), Some("max"));
        assert_eq!(zai_reasoning_effort_for("glm-5.4", "high").as_deref(), Some("high"));
        // GLM-5.3/5.4 accept only low/high/max: medium rounds up.
        assert_eq!(zai_reasoning_effort_for("glm-5.4", "medium").as_deref(), Some("high"));
        assert_eq!(zai_reasoning_effort_for("glm-5.3-flashx", "low").as_deref(), Some("low"));
        assert_eq!(zai_reasoning_effort_for("glm-5.2", "medium").as_deref(), Some("medium"));
        assert_eq!(zai_reasoning_effort_for("glm-5.2", "off").as_deref(), Some("none"));
        // Pre-5.2 models document no reasoning_effort parameter.
        assert_eq!(zai_reasoning_effort_for("glm-4.7", "high"), None);
        assert_eq!(zai_reasoning_effort_for("glm-5.1", "off"), None);
        assert_eq!(zai_reasoning_effort_for("gpt-5.3", "high"), None);
    }

    #[test]
    fn zai_forced_thinking_models() {
        assert!(zai_forced_thinking("glm-5.4"));
        assert!(zai_forced_thinking("glm-5.3-flashx"));
        assert!(!zai_forced_thinking("glm-5.2"));
        assert!(!zai_forced_thinking("glm-4.7"));
    }

    #[test]
    fn detects_image_models() {
        assert!(is_image_model("zai-image"));
        assert!(is_image_model("z-ai/zai-image"));
        assert!(is_image_model("openai/gpt-image-2"));
        assert!(is_image_model("dall-e-3"));
        assert!(is_image_model("google/imagen-4"));
        assert!(is_image_model("bytedance-seed/seedream-4.5"));
        assert!(!is_image_model("glm-5.2"));
        assert!(!is_image_model("gpt-4o"));
        assert!(!is_image_model("gpt-5.3"));
    }

    #[test]
    fn image_root_maps_agent_base_to_api_v1() {
        assert_eq!(
            image_api_root("https://h.example.com/api/agent/v1"),
            "https://h.example.com/api/v1"
        );
        assert_eq!(
            image_api_root("https://h.example.com/api/agent/v1/"),
            "https://h.example.com/api/v1"
        );
        assert_eq!(
            image_api_root("https://api.openai.com/v1"),
            "https://api.openai.com/v1"
        );
        assert_eq!(
            image_api_root("https://openrouter.ai/api/v1/"),
            "https://openrouter.ai/api/v1"
        );
    }

    #[test]
    fn image_srcs_parses_gateway_shapes() {
        let urls = serde_json::json!({
            "status": "completed",
            "urls": ["https://cdn.example.com/a.png", "https://cdn.example.com/b.png"]
        });
        assert_eq!(
            image_srcs_from_json(&urls),
            vec!["https://cdn.example.com/a.png", "https://cdn.example.com/b.png"]
        );

        let b64 = serde_json::json!({ "data": [{ "b64_json": "QUJD" }] });
        assert_eq!(
            image_srcs_from_json(&b64),
            vec!["data:image/png;base64,QUJD"]
        );

        let openai_url = serde_json::json!({ "data": [{ "url": "https://x/y.jpg" }] });
        assert_eq!(image_srcs_from_json(&openai_url), vec!["https://x/y.jpg"]);

        assert!(image_srcs_from_json(&serde_json::json!({ "status": "pending" })).is_empty());

        // The Z.ai bridge's b64_json replies carry JPEG (`/9j/` prefix), and
        // its url-mode replies carry a root-relative path: base64 wins over
        // any url in the same item, and `path` beats an absolute `url`
        // (which the bridge used to build from its internal Host header).
        let bridge_b64 = serde_json::json!({
            "status": "done",
            "data": [{ "b64_json": "/9j/4AAQ", "url": "https://ws-internal.example.com/x.jpg" }]
        });
        assert_eq!(
            image_srcs_from_json(&bridge_b64),
            vec!["data:image/jpeg;base64,/9j/4AAQ"]
        );

        let bridge_path = serde_json::json!({
            "status": "done",
            "data": [{
                "url": "https://ws-internal.example.com/generated-images/img_x.jpg",
                "path": "/generated-images/img_x.jpg"
            }]
        });
        assert_eq!(
            image_srcs_from_json(&bridge_path),
            vec!["/generated-images/img_x.jpg"]
        );

        assert_eq!(b64_image_mime("iVBORw0KGgo="), "image/png");
        assert_eq!(b64_image_mime("R0lGODlh"), "image/gif");
        assert_eq!(b64_image_mime("UklGRi4="), "image/webp");
    }

    #[test]
    fn image_url_resolution_joins_public_origin() {
        let root = "https://preview.example.com/api/v1";
        // Bridge relative file path -> web root of the PUBLIC host.
        assert_eq!(
            resolve_image_url("/generated-images/img_x.jpg", root),
            "https://preview.example.com/generated-images/img_x.jpg"
        );
        assert_eq!(
            resolve_image_url("generated-images/img_x.jpg", root),
            "https://preview.example.com/generated-images/img_x.jpg"
        );
        // Absolute and inline sources pass through untouched.
        assert_eq!(
            resolve_image_url("https://cdn.example.com/a.png", root),
            "https://cdn.example.com/a.png"
        );
        assert_eq!(
            resolve_image_url("data:image/png;base64,QUJD", root),
            "data:image/png;base64,QUJD"
        );
        assert_eq!(url_origin(root).as_deref(), Some("https://preview.example.com"));
    }

    #[test]
    fn job_poll_url_resolution() {
        let jobs = "https://h.example.com/api/v1/images/jobs";
        assert_eq!(
            resolve_poll_url("https://other.example.com/j/1", jobs),
            "https://other.example.com/j/1"
        );
        assert_eq!(
            resolve_poll_url("/api/v1/images/jobs/1", jobs),
            "https://h.example.com/api/v1/images/jobs/1"
        );
        assert_eq!(resolve_poll_url("1", jobs), "https://h.example.com/api/v1/images/jobs/1");

        // The generations-created job shape the Z.ai bridge returns.
        let job = serde_json::json!({
            "id": "imgjob_mxpj86nv_7b72566d20",
            "object": "image_job",
            "status": "processing",
            "model": "zai-image",
            "async": true,
            "poll_url": "/api/v1/images/jobs/imgjob_mxpj86nv_7b72566d20"
        });
        assert_eq!(
            payload_poll_url(&job, jobs).as_deref(),
            Some("https://h.example.com/api/v1/images/jobs/imgjob_mxpj86nv_7b72566d20")
        );
        assert!(!is_failed_status(job_status(&job).as_deref()));
        assert!(!is_done_status(job_status(&job).as_deref()));
        assert!(is_done_status(Some("done")));
    }

    #[test]
    fn image_job_progress_parsing_and_estimate() {
        assert_eq!(job_progress(&serde_json::json!({ "progress": 42 })), Some(42));
        assert_eq!(job_progress(&serde_json::json!({ "percentage": 0.5 })), Some(50));
        assert_eq!(job_progress(&serde_json::json!({ "percent": "73" })), Some(73));
        assert_eq!(job_progress(&serde_json::json!({ "progress": 140 })), Some(100));
        assert_eq!(job_progress(&serde_json::json!({ "status": "processing" })), None);

        assert_eq!(estimated_progress(0), 0);
        assert!(estimated_progress(10) >= 15 && estimated_progress(10) <= 20);
        assert!(estimated_progress(120) > estimated_progress(10));
        assert!(estimated_progress(3600) <= 95);
    }

    #[test]
    fn image_mime_sniffing() {
        assert_eq!(
            sniff_image_mime(b"\x89PNG\r\n\x1a\nxxxx", None).as_deref(),
            Some("image/png")
        );
        assert_eq!(
            sniff_image_mime(b"not-an-image", Some("image/jpeg; charset=binary")).as_deref(),
            Some("image/jpeg")
        );
        assert_eq!(sniff_image_mime(b"hello", Some("text/html")), None);
    }

    #[test]
    fn detects_openrouter_family_gateways() {
        assert!(is_openrouter_gateway("https://openrouter.ai/api/v1"));
        assert!(is_openrouter_gateway("https://api.kilo.ai/api/openrouter"));
        assert!(!is_openrouter_gateway("https://api.openai.com/v1"));
        assert!(!is_openrouter_gateway("http://localhost:11434/v1"));
    }
}
