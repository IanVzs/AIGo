# aigo 发布包签名

`RPM-GPG-KEY-aigo-IanVzs.asc` 是 aigo 官方 RPM 包的 GPG 公钥，用于验证你拿到的
`.rpm` 文件确实由 IanVzs（`ianvzs@outlook.com`）打包发布、且没有被中间篡改。

公钥指纹：

```
B563 E566 4D1D 87FA 3C56  BF55 C608 8E13 9E1E ECE1
```

## 验证步骤（Fedora / RHEL / openSUSE / 其他 RPM 系发行版）

1. 导入公钥到 rpm 信任链：

    ```bash
    sudo rpm --import RPM-GPG-KEY-aigo-IanVzs.asc
    ```

2. 校验拿到的 RPM 包签名：

    ```bash
    rpm --checksig ai-go-x.y.z-1.x86_64.rpm
    ```

    输出含 `digests signatures OK` / `digests OK, pgp md5 OK` 等字样表示签名有效。

3. 正式安装：

    ```bash
    sudo dnf install ./ai-go-x.y.z-1.x86_64.rpm
    ```

    若公钥已导入，安装过程不会再出现 "跳过 OpenPGP 检查" 警告。

## 我不想验证签名

直接 `sudo dnf install ./ai-go-x.y.z-1.x86_64.rpm` 即可，dnf 对本地包默认不强制
GPG 校验，会打一条"跳过"警告但不影响安装。
