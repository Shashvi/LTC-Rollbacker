use tauri::Manager;

// One generic GET for all Blockbook REST calls. JSON parsing happens in TypeScript.
// Keeping network I/O in Rust eliminates CORS entirely (webview → Rust → clearnet).
#[tauri::command]
async fn blockbook_get(url: String) -> Result<String, String> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(10))
        // Neutral user-agent — custom strings trigger Cloudflare bot detection on Trezor nodes
        .user_agent("Mozilla/5.0 (compatible; reqwest/0.12)")
        .build()
        .map_err(|e| e.to_string())?;

    let response = client
        .get(&url)
        .header("Accept", "application/json")
        .send()
        .await
        .map_err(|e| format!("NETWORK_ERROR: {e}"))?;

    let status = response.status();
    if !status.is_success() {
        // Surface the HTTP status so the TypeScript bridge rotates endpoints
        return Err(format!("HTTP_{}: {url}", status.as_u16()));
    }

    response
        .text()
        .await
        .map_err(|e| format!("READ_ERROR: {e}"))
}

// Broadcast keeps the existing Electrum JSON-RPC path — most public LTC nodes
// accept it for broadcasting even if we use Blockbook REST for queries.
#[tauri::command]
async fn broadcast_tx(hex: String, endpoint: String) -> Result<String, String> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(15))
        .user_agent("ltc-rollbacker/0.1.0")
        .build()
        .map_err(|e| e.to_string())?;

    let payload = serde_json::json!({
        "jsonrpc": "2.0",
        "method":  "blockchain.transaction.broadcast",
        "params":  [hex],
        "id":      1,
    });

    client
        .post(&endpoint)
        .json(&payload)
        .send()
        .await
        .map_err(|e| format!("NETWORK_ERROR: {e}"))?
        .text()
        .await
        .map_err(|e| format!("READ_ERROR: {e}"))
}

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_store::Builder::default().build())
        .invoke_handler(tauri::generate_handler![blockbook_get, broadcast_tx])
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
