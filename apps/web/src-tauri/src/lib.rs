use reqwest::{Client, Method, Url};
use serde::Serialize;
use std::time::Duration;

#[derive(Serialize)]
struct DesktopApiResponse {
    status: u16,
    body: String,
}

/// Desktop requests are sent by Rust so the WebView does not need cross-origin access.
/// The frontend supplies only an API path; credentials are attached here per request.
#[tauri::command]
async fn desktop_api_request(
    base_url: String,
    path: String,
    method: String,
    body: Option<String>,
    token: Option<String>,
) -> Result<DesktopApiResponse, String> {
    let base = Url::parse(&base_url).map_err(|_| "Invalid Talorys server URL".to_string())?;
    if base.scheme() != "https" && !(cfg!(debug_assertions) && base.scheme() == "http" && (base.host_str() == Some("localhost") || base.host_str() == Some("127.0.0.1"))) {
        return Err("The Talorys server URL must use HTTPS".into());
    }
    if base.query().is_some() || base.fragment().is_some() || !base.username().is_empty() || base.password().is_some() {
        return Err("Invalid Talorys server URL".into());
    }
    if !path.starts_with("/api/") || path.starts_with("//") || path.contains("..") || path.chars().any(char::is_control) {
        return Err("Only Talorys API paths are allowed".into());
    }

    let method = method.to_ascii_uppercase();
    if !matches!(method.as_str(), "GET" | "POST" | "PATCH" | "PUT" | "DELETE") {
        return Err("Unsupported HTTP method".into());
    }
    let method = Method::from_bytes(method.as_bytes()).map_err(|_| "Invalid HTTP method".to_string())?;

    let url = base.join(path.trim_start_matches('/')).map_err(|_| "Invalid API path".to_string())?;
    if url.origin() != base.origin() {
        return Err("API request cannot leave the configured Talorys server".into());
    }

    let client = Client::builder()
        .timeout(Duration::from_secs(180))
        .build()
        .map_err(|error| format!("Could not initialize network client: {error}"))?;

    let mut request = client
        .request(method, url)
        .header("x-talorys-client", "desktop")
        .header("x-talorys-request", "1")
        .header("accept", "application/json, text/event-stream");

    if let Some(token) = token.filter(|value| !value.is_empty()) {
        request = request.bearer_auth(token);
    }
    if let Some(body) = body {
        request = request.header("content-type", "application/json").body(body);
    }

    let response = request.send().await.map_err(|error| {
        if error.is_timeout() {
            "Talorys request timed out. Check your connection and try again.".to_string()
        } else {
            format!("Could not reach the Talorys server: {error}")
        }
    })?;
    let status = response.status().as_u16();
    let bytes = response.bytes().await.map_err(|error| format!("Could not read the Talorys response: {error}"))?;
    if bytes.len() > 8 * 1024 * 1024 {
        return Err("The Talorys response was larger than the desktop client allows.".into());
    }
    let body = String::from_utf8(bytes.to_vec()).map_err(|_| "Talorys returned a non-text response.".to_string())?;

    Ok(DesktopApiResponse { status, body })
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![desktop_api_request])
        .run(tauri::generate_context!())
        .expect("failed to run Talorys");
}
