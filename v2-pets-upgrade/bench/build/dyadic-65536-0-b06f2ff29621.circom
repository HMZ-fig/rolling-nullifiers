pragma circom 2.1.0;
include "authorization.circom";
component main {public [root, timestamp, scope, message]} = Direct(16, 20, 2);
