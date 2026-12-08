pragma circom 2.1.0;

include "authorization.circom";

template StableLane(depth) {
    signal input root;
    signal input timestamp;
    signal input scope;
    signal input message;
    signal input secret;
    signal input registrationSalt;
    signal input lane;
    signal input leafIndex;
    signal input siblings[depth];
    signal output stableKey;

    component member = Membership(depth);
    member.secret <== secret;
    member.registrationSalt <== registrationSalt;
    member.leafIndex <== leafIndex;
    for (var i = 0; i < depth; i++) {
        member.siblings[i] <== siblings[i];
    }
    root === member.root;

    component clock = Num2Bits(48);
    clock.in <== timestamp;
    component lanes = Num2Bits(3);
    lanes.in <== lane;

    component key = Poseidon(3);
    key.inputs[0] <== secret;
    key.inputs[1] <== scope;
    key.inputs[2] <== lane;
    stableKey <== key.out;

    signal messageSquared <== message * message;
}

component main {public [root, timestamp, scope, message]} = StableLane(20);
