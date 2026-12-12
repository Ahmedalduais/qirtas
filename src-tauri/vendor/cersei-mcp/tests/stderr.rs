//! A server that dies without answering must fail fast and say why.
//!
//! Bridges such as `mcp-remote` print rate limits and auth errors to stderr and
//! exit, so a bare "timed out" hides the only useful information.

use std::collections::HashMap;
use std::time::{Duration, Instant};

use cersei_mcp::transport::StdioTransport;

#[tokio::test]
async fn reports_stderr_instead_of_waiting_for_the_timeout() {
    #[cfg(windows)]
    let (command, args) = (
        "cmd",
        vec![
            "/c".to_string(),
            "echo boom-rate-limit 1>&2 & exit 1".to_string(),
        ],
    );
    #[cfg(not(windows))]
    let (command, args) = (
        "sh",
        vec![
            "-c".to_string(),
            "echo boom-rate-limit 1>&2; exit 1".to_string(),
        ],
    );

    let mut transport = StdioTransport::spawn(command, &args, &HashMap::new())
        .await
        .expect("spawn the fake server");

    let started = Instant::now();
    let error = transport
        .request("initialize", None)
        .await
        .expect_err("the server never answers");

    let text = error.to_string();
    assert!(
        text.contains("boom-rate-limit"),
        "stderr should be part of the error, got: {text}"
    );
    assert!(
        started.elapsed() < Duration::from_secs(5),
        "the transport should notice the exit, took {:?}",
        started.elapsed()
    );
}
