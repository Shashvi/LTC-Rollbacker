use tauri::Manager;

// Generic GET for all Esplora REST calls. JSON parsing happens in TypeScript.
// Keeping network I/O in Rust eliminates CORS entirely (webview → Rust → clearnet).
#[tauri::command]
async fn blockbook_get(url: String) -> Result<String, String> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(10))
        .user_agent("Mozilla/5.0 (compatible; reqwest/0.12)")
        .build()
        .map_err(|e| e.to_string())?;

    let response = client
        .get(&url)
        .header("Accept", "application/json, text/plain")
        .send()
        .await
        .map_err(|e| format!("NETWORK_ERROR: {e}"))?;

    let status = response.status();
    if !status.is_success() {
        return Err(format!("HTTP_{}: {url}", status.as_u16()));
    }

    response
        .text()
        .await
        .map_err(|e| format!("READ_ERROR: {e}"))
}

// Esplora broadcast: POST /api/tx with raw hex as text/plain body.
// Returns the broadcast txid as a plain-text string on success.
#[tauri::command]
async fn esplora_broadcast(url: String, hex: String) -> Result<String, String> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(30))
        .user_agent("Mozilla/5.0 (compatible; reqwest/0.12)")
        .build()
        .map_err(|e| e.to_string())?;

    let response = client
        .post(&url)
        .header("Content-Type", "text/plain")
        .body(hex)
        .send()
        .await
        .map_err(|e| format!("NETWORK_ERROR: {e}"))?;

    let status = response.status();
    let body = response
        .text()
        .await
        .map_err(|e| format!("READ_ERROR: {e}"))?;

    if !status.is_success() {
        return Err(format!("BROADCAST_FAILED (HTTP {}): {}", status.as_u16(), body.trim()));
    }

    Ok(body.trim().to_string())
}

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_store::Builder::default().build())
        .invoke_handler(tauri::generate_handler![blockbook_get, esplora_broadcast])
        .setup(|app| {
            #[cfg(debug_assertions)]
            app.get_webview_window("main")
                .expect("main window")
                .open_devtools();
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error running tauri application");
}
