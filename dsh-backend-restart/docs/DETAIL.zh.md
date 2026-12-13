**在插件自己的详情页上重启后端。** 该操作会通过 `/backend-restart` RPC 通道请求正在运行的 Host 替换自身，并在后继进程开始监听后重新加载页面。正在运行的轮次、终端和浏览器连接都会中断。

[完整文档](https://github.com/jinluchang/deepseek-harness-plugins/blob/main/dsh-backend-restart/README.zh.md)
