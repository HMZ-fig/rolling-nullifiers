pragma circom 2.1.0;
include "authorization.circom";
component main {public [root, timestamp, scope, message]} = Direct(6, 20, 0);
