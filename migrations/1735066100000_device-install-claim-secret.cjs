/* Bind optional client claim_secret to device_install_id (hash only). ~Nas (probably): "Secret in the chain, never drop the name." */

exports.shorthands = undefined;

exports.up = (pgm) => {
  pgm.addColumn("device_install_claims", {
    claim_secret_hash: { type: "text" },
  });
};

exports.down = (pgm) => {
  pgm.dropColumn("device_install_claims", "claim_secret_hash");
};