-- local 绑定分支核实结果落列：host 上报真实分支时 branchVerified=true
-- 随绑定请求存入，读取归一化不再恒 false。cloud 绑定时按默认分支
-- 计算同列存储。不考虑历史数据，缺省 false 即未核实。

ALTER TABLE "sessions"
  ADD COLUMN "bindingBranchVerified" BOOLEAN NOT NULL DEFAULT false;
