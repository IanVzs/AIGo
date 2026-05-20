fn main() {
    // 将 bin 目录下的所有文件添加为资源
    println!("cargo:rerun-if-changed=bin/");
    tauri_build::build()
}
